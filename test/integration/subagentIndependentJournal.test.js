// ==========================================
// CONCURRENT AND REUSED CHILD IDS OUTLIVE THE PARENT JOURNAL
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cr from 'node:crypto';
import * as sm from '../../src/extension/agents/subagents/subagentManager.js';
import * as sc from '../../src/extension/manager/subagents/subagentControlService.js';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as mc from '../../src/UI/manager/subagents/matchesChildSession.js';
import * as gt from '../fixtures/subagents/createGate.js';

// The parent can finish while two independent tool providers still hold their streams.
async function checkIndependentRuns() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'independent-'));
  var context = { globalStorageUri: { fsPath: root } };
  var parent = cr.randomUUID();
  var journal = await oj.openTurnJournal(context, parent, cr.randomUUID());
  var gate = gt.createGate();
  async function run(task, config, options) {
    await gate.promise;
    options.journal.record('chunk', { sessionId: options.sessionId, iteration: 1, chunk: { thinking: task, content: task } });
    await options.journal.flush();
    return { done: true, content: task };
  }
  function spawn(id, task) {
    return sm.spawnSubagent({ id, task, parentSessionId: parent }, { agentRunner: run, journal });
  }
  try {
    var first = spawn('worker', 'first');
    var second = spawn('worker-1', 'second');
    await journal.close(true);
    gate.resolve();
    await Promise.all([first.promise, second.promise]);
    var third = spawn('worker', 'third');
    await third.promise;
    sm.disposeSubagents(parent);
    var rows = await sc.listSubagentsWithTraces(parent, context);
    at.equal(rows.length, 3);
    var ids = new Set();
    for (var row of rows) {
      ids.add(row.sessionId);
      at.equal(row.status, 'completed');
      at.equal(row.trace.steps[0].llmCall.thinking, row.task);
      at.equal(row.trace.finalResponse.text, row.task);
    }
    at.equal(ids.size, 3);
    at.equal(mc.matchesChildSession(first, third), false);
    at.equal(mc.matchesChildSession(first, first), true);
  } finally {
    gate.resolve();
    await journal.close(false);
    sm.disposeSubagents(parent);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('concurrent children and reused agent IDs survive an early parent commit', checkIndependentRuns);
