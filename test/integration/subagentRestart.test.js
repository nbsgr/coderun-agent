// ==========================================
// CROSS PROCESS SUBAGENT RESTART AND CRASH RECOVERY
// ==========================================
import * as de from '../../src/extension/agents/subagents/delegationEngine.js';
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

// A failed lookup or an old session must never consume a newer launch.
function checkReusedWorker() {
  var pending = [];
  var spawn = { function: { name: 'spawn_subagent' } };
  var wait = { function: { name: 'wait_for_subagent' } };
  for (var session of ['old', 'new']) {
    de.trackSpawnedSubagents([spawn], pending, [{ result: {
      subagent_id: 'worker', subagentSessionId: session, success: true, status: 'running'
    } }]);
  }
  de.trackSpawnedSubagents([wait], pending, [{ result: { success: false, subagent_id: 'worker' } }]);
  at.equal(pending.length, 2);
  de.trackSpawnedSubagents([wait], pending, [{ result: {
    success: false, subagentSessionId: 'old', result: { status: 'stopped' }
  } }]);
  at.equal(pending.length, 1);
  at.equal(pending[0].sessionId, 'new');
}

ts.test('explicit waits only consume the resolved worker session', checkReusedWorker);

// Restore with a fresh registry and no in-memory child or provider.
async function checkRestart() {
  for (var mode of ['explicit', 'wait', 'parallel', 'background', 'sync', 'completed', 'crash', 'denied']) {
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
      if (mode !== 'crash') {
        var replies = [];
        for (var message of saved.messages) {
          if (message.tool_name === 'spawn_subagent') at.equal(message.result.status, 'completed');
          if (message.tool_name === 'subagent_response' || message.tool_name === 'wait_for_subagent' ||
              (mode === 'wait' && message.tool_name === 'spawn_subagent')) replies.push(message);
        }
        at.equal(replies.length, 1);
        at.equal(replies[0].result.subagent_id, 'worker');
        at.equal(replies[0].result.success, true);
      }
      var children = await sc.listSubagentsWithTraces('cr_restart', context);
      var traces = await tq.querySubagentTraces('cr_restart', context);
      at.equal(children.length, 1);
      at.equal(traces.length, 1);
      var child = children[0];
      at.equal(child.execution, ['background', 'parallel', 'wait'].includes(mode) ? mode : 'async');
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

ts.test('restart preserves all execution modes, explicit waits, denied calls, large tool results and a killed process', checkRestart);

function checkFailedSpawns() {
  var pending = [];
  var args = { id: 'demo-sync', execution: 'sync' };
  var call = { function: { name: 'spawn_subagent', arguments: JSON.stringify(args) } };
  var failed = { success: false, agentId: 'agent_root_parent', message: 'Validation failed' };
  de.trackSpawnedSubagents([call], pending, [{ result: failed }]);
  de.trackSpawnedSubagents([call], pending, [{ result: { ...failed, subagent_id: args.id } }]);
  de.trackSpawnedSubagents([call], pending, []);
  de.trackSpawnedSubagents([call], pending, [{ result: { success: true, status: 'completed', execution: 'wait', subagent_id: 'done' } }]);
  at.deepEqual(pending, []);
  var success = { success: true, status: 'running', subagent_id: args.id, agentId: 'agent_root_parent', execution: 'async' };
  de.trackSpawnedSubagents([call, call], pending, [{ result: success }, { result: success }]);
  at.equal(pending.length, 1);
  at.equal(pending[0].id, args.id);
  at.equal(pending[0].execution, 'async');
}

ts.test('failed and missing launches never schedule a parent or guessed child lookup', checkFailedSpawns);
