// ==========================================
// RESTORE JOURNAL ONLY CHILDREN AND UNINDEXED SIBLINGS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as os from 'node:os';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as pr from '../../src/extension/manager/subagents/planChildRepair.js';
import * as ir from '../../src/extension/repository/subagents/installChildRepair.js';
import * as sc from '../../src/extension/manager/subagents/subagentControlService.js';
import * as st from '../../src/extension/tools/subagent/subagentStatus.js';
import * as wt from '../../src/extension/tools/subagent/waitForSubagent.js';
import * as sl from '../../src/extension/tools/subagent/subagentsList.js';

// Reconstruct a session from a parent journal without using an in-memory registry.
async function checkDiscovery() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'journal-discovery-'));
  var parent = 'cr_discovery';
  var sid = 'session_sub_primary';
  var context = { globalStorageUri: { fsPath: root } };
  try {
    var journal = await oj.openTurnJournal(context, parent, cr.randomUUID());
    journal.record('child_prompt', { sessionId: sid, parentSessionId: parent, agentId: 'worker', task: 'test' });
    journal.record('child_result', { sessionId: sid, status: 'completed', loopResult: { content: 'saved answer', verified: true } });
    await journal.close(true);
    var repair = await pr.planChildRepair(root);
    at.equal(repair.plan.length, 1);
    await ir.installChildRepair(root, repair);
    at.equal((await pr.planChildRepair(root)).plan.length, 0);
    await fs.mkdir(pa.join(root, 'traces'));
    for (var id of [sid, 'session_sub_sibling']) {
      var trace = { id, sessionId: id, parentSessionId: parent, agentId: id, status: 'completed', completedAt: 4, steps: [] };
      var hash = cr.createHash('sha256').update(id).digest('hex').slice(0, 16);
      await fs.writeFile(pa.join(root, 'traces', 'trace_' + id + '_' + hash + '.json'), JSON.stringify([trace]));
    }
    var children = await sc.listSubagentsWithTraces(parent, context);
    at.equal(children.length, 2);
    var toolContext = { sessionId: parent, extensionContext: context };
    var list = await result(sl.subagentsListTool({}, toolContext));
    at.equal(list.count, 2);
    var status = await result(st.subagentStatusTool({ agentId: 'worker' }, toolContext));
    at.equal(status.current_agent_state, 'completed');
    at.equal(status.latest_result.verified, true);
    var wait = await result(wt.waitForSubagentTool({ agentId: sid }, toolContext));
    at.equal(wait.result.content, 'saved answer');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function result(stream) {
  for await (var event of stream) {
    if (event.type === 'tool_result') return event;
  }
  throw new Error('Missing tool result');
}

ts.test('dashboard and agent tools find journal-only sessions and siblings', checkDiscovery);
