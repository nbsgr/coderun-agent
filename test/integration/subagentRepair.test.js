// ==========================================
// NON DESTRUCTIVE LEGACY CHILD HISTORY REPAIR
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cr from 'node:crypto';
import * as pr from '../../src/extension/manager/subagents/planChildRepair.js';
import * as ir from '../../src/extension/repository/subagents/installChildRepair.js';
import * as sc from '../../src/extension/manager/subagents/subagentControlService.js';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';

// Distinct provider and execution IDs must identify the same call after replay.
async function checkLegacyRepair() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'legacy-child-'));
  try {
    var parent = 'cr_repair';
    var context = { globalStorageUri: { fsPath: root } };
    var sid = 'session_sub_test';
    var journal = await oj.openTurnJournal(context, parent, cr.randomUUID());
    var fn = { name: 'inspect', arguments: '{"input":"value"}' };
    journal.record('child_prompt', { sessionId: sid, parentSessionId: parent, task: 'old task' });
    journal.record('chunk', { sessionId: sid, iteration: 1, chunk: { thinking: 'thinking',
      tool_calls: [{ index: 0, id: 'provider', function: fn }] } });
    journal.record('tool_calls', { sessionId: sid, iteration: 1, calls: [{ id: 'execution', function: fn }] });
    journal.record('tool_result', { sessionId: sid, tcId: 'execution', toolName: 'inspect', args: { input: 'value' },
      result: { output: { value: 0 }, success: true } });
    await journal.close(true);
    await fs.mkdir(pa.join(root, 'traces'));
    var original = JSON.stringify([{ id: 'trace', sessionId: sid, agentType: 'subagent', agentId: 'worker', task: 'old task',
      parentSessionId: parent, status: 'completed', completedAt: 123, steps: [], finalResponse: { text: 'answer' } }]);
    var name = 'trace_session_sub_test.json';
    await fs.writeFile(pa.join(root, 'traces', name), original);
    var chat = { id: parent, messages: [] };
    for (var id of ['worker', 'worker2']) {
      chat.messages.push({ tool_name: 'spawn_subagent', result: {
        agentId: id, task: 'old task', args: { context: 'context ' + id }
      } });
    }
    await fs.writeFile(pa.join(root, 'chats', parent + '.json'), JSON.stringify(chat));
    var extra = { id: 'trace2', agentType: 'subagent', parentSessionId: parent,
      agentId: 'worker2', sessionId: 'session_sub_other', task: 'old task', steps: [] };
    await fs.writeFile(pa.join(root, 'traces', 'trace_session_sub_other.json'), JSON.stringify([extra]));
    var preview = await pr.planChildRepair(root);
    at.equal(preview.plan.length, 2);
    for (var entry of preview.plan) {
      var data = entry.records[0].data;
      at.equal(data.context, 'context ' + data.agentId);
    }
    var backup = await ir.installChildRepair(root, preview);
    at.equal(await fs.readFile(pa.join(root, 'traces', name), 'utf8'), original);
    at.equal(await fs.readFile(pa.join(backup, 'original', 'traces', name), 'utf8'), original);
    at.equal((await pr.planChildRepair(root)).plan.length, 0);
    var rows = await sc.listSubagentsWithTraces(parent, context);
    at.equal(rows.length, 2);
    var tools;
    for (var row of rows) {
      at.equal(row.trace.contextPrompt, 'context ' + row.agentId);
      if (row.sessionId === sid) tools = row.trace.steps[0].toolCalls;
    }
    at.equal(tools.length, 1);
    at.equal(tools[0].id, 'execution');
    at.equal(tools[0].providerId, 'provider');
    at.deepEqual(tools[0].output, { value: 0 });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('legacy repair verifies originals and is idempotent', checkLegacyRepair);
