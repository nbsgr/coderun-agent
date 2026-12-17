// ==========================================
// CROSS PROCESS SUBAGENT RESTART AND CRASH RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as sc from '../../src/extension/manager/subagents/subagentControlService.js';
import * as tq from '../../src/extension/manager/traces/traceQueryService.js';
import * as ui from '../../src/UI/manager/subagents/subagentCards.js';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as rj from '../../src/extension/manager/chats/recoverTurnJournals.js';

// Restore with a fresh registry and no in-memory child or provider.
async function checkRestart() {
  for (var mode of ['completed', 'crash', 'denied']) {
    var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'child-restart-'));
    try {
      var context = { globalStorageUri: { fsPath: root } };
      var writer = cp.spawnSync(process.execPath, ['test/fixtures/subagents/writeChildRun.js', mode], {
        env: { ...process.env, USERPROFILE: root, HOME: root, TEMP: root, TMP: root }, encoding: 'utf8', timeout: 30000
      });
      at.equal(writer.status, mode === 'crash' ? 23 : 0, writer.stdout + writer.stderr);
      await rj.recoverTurnJournals(context, save);
      var saved = await js.readFullJsonlConversation(root, 'cr_restart');
      at.ok(JSON.stringify(saved.messages).includes('provider_tool'));
      var children = await sc.listSubagentsWithTraces('cr_restart', context);
      var traces = await tq.querySubagentTraces('cr_restart', context);
      at.equal(children.length, 1);
      at.equal(traces.length, 1);
      var child = children[0];
      at.equal(child.status, mode === 'crash' ? 'interrupted' : 'completed');
      var html = ui.buildSubagentExecutionChatHtml(child);
      var first = traces[0].steps[0];
      at.equal(first.llmCall.thinking, 'first thought');
      at.equal(first.llmCall.content, 'before tool');
      at.equal(first.toolCalls.length, 1);
      var tool = first.toolCalls[0];
      at.equal(tool.id, 'provider_tool');
      at.equal(tool.toolName, 'read_file');
      at.equal(tool.input.file_path, 'sample.txt');
      if (mode === 'denied') at.equal(tool.rawResult.denied, true);
      else at.equal(tool.output, 'X'.repeat(85000) + 'tail');
      for (var field of ['child task', 'exact context', 'first thought', 'before tool', 'provider_tool', 'read_file', 'sample.txt']) {
        at.ok(html.includes(field), field);
      }
      if (mode !== 'crash') {
        at.equal(traces[0].steps[1].llmCall.thinking, 'last thought');
        at.equal(traces[0].steps[1].llmCall.content, 'after tool');
        at.ok(html.indexOf('after tool') > html.indexOf('provider_tool'));
        at.equal(html.split('after tool').length, 2);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  async function save(payload) {
    await js.writeFullJsonlConversation(root, { id: 'cr_restart', title: 'test', messages: payload.delta.upsertMessages });
    return { ok: true };
  }
}

ts.test('restart preserves async delegation, denied calls, large tool results and a killed process', checkRestart);
