// ==========================================
// DEFER CHILD SUCCESS UNTIL DURABLE STORAGE
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sc from '../../src/extension/manager/subagents/subagentControlService.js';
import * as sm from '../../src/extension/agents/subagents/subagentManager.js';
import * as gt from '../fixtures/subagents/createGate.js';

// A slow write and an unsuccessful write must never result in premature success.
async function checkCommit() {
  var parent = 'commit-test';
  var events = [];
  var gate;
  var writing;
  var fail;
  async function run(task, config, options) {
    options.sendEvent({ type: 'agent_done', reason: 'completed' });
    return { done: true, content: task };
  }
  function receive(event) {
    events.push(event.type);
  }
  try {
    for (fail of [false, true]) {
      events.length = 0;
      gate = gt.createGate();
      writing = gt.createGate();
      var child = sm.spawnSubagent({ id: 'worker', task: 'answer', parentSessionId: parent },
        { agentRunner: run, sendEvent: receive, journal: { record, flush } });
      await writing.promise;
      at.deepEqual(events, ['subagent_spawned']);
      gate.resolve();
      if (fail) {
        await at.rejects(child.promise, /fixture failure/);
        var rows = await sc.listSubagentsWithTraces(parent);
        at.equal(rows[0].status, 'interrupted');
        at.equal(rows[0].result.success, false);
        at.equal(rows[0].trace.status, 'interrupted');
        at.deepEqual(events, ['subagent_spawned']);
      } else {
        await child.promise;
        at.deepEqual(events, ['subagent_spawned', 'agent_done', 'subagent_completed']);
      }
    }
  } finally {
    sm.disposeSubagents(parent);
  }
  function record(type) {
    if (type === 'child_result') writing.resolve();
  }
  async function flush() {
    if (!events.includes('subagent_spawned')) throw new Error('Unexpected write');
    if (!sm.getSubagent('worker', parent).result) return;
    await gate.promise;
    if (fail) throw new Error('fixture failure');
  }
}

ts.test('success events wait for persistence and a rejected commit stays rejected', checkCommit);
