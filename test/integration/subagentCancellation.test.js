// ==========================================
// STOP, PAUSE, TIMEOUT AND DISPOSAL RACES
// ==========================================
import * as stop from '../../src/extension/tools/subagent/stopSubagent.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from 'node:timers/promises';
import * as sm from '../../src/extension/agents/subagents/subagentManager.js';
import * as as from '../../src/extension/agents/state/agentState.js';
import * as gt from '../fixtures/subagents/createGate.js';
import * as fx from '../fixtures/subagents/runChild.js';

// A parent cancellation must release paused workers without crossing chat boundaries.
async function checkParentAbort() {
  var parent = 'abort-parent';
  var starts = 0;
  async function runner() {
    starts++;
    return { done: true };
  }
  function wrongParent() {
    sm.stopSubagent('worker', 'other-chat');
  }
  function launch() {
    return sm.spawnSubagent({ id: 'worker', task: 'cancel', execution: mode },
      { sessionId: parent, agentRunner: runner, signal: controller });
  }
  try {
    for (var mode of ['wait', 'sync', 'parallel', 'async', 'background']) {
      var controller = new AbortController();
      var child = launch();
      sm.pauseSubagent('worker', parent);
      at.throws(wrongParent, /not found/);
      var outcome;
      for await (var event of stop.stopSubagentTool({ agentId: 'worker' }, {})) {
        if (event.type === 'tool_result') outcome = event;
      }
      at.equal(outcome.success, false);
      at.equal(child.status, 'paused');
      controller.abort();
      at.equal((await child.promise).status, 'stopped');
      at.throws(launch, /Parent session stopped/);
    }
    at.equal(starts, 0);
  } finally {
    sm.disposeSubagents(parent);
  }
}

ts.test('parent abort releases all modes and an unrelated parent cannot stop the child', checkParentAbort);

// Never start a child after a stop during prompt setup or while waiting for resume.
async function checkEarlyStop() {
  var parent = 'early-stop-parent';
  var starts = 0;
  async function runner() {
    starts++;
    return { done: true };
  }
  try {
    var fixture = fx.runChild(parent, runner);
    var child = fixture.child;
    sm.pauseSubagent('worker', parent);
    sm.pauseSubagent('worker', parent);
    sm.resumeSubagent('worker', parent);
    sm.resumeSubagent('worker', parent);
    sm.pauseSubagent('worker', parent);
    sm.stopSubagent('worker', parent, 'parent stopped');
    sm.stopSubagent('worker', parent, 'again');
    var result = await child.promise;
    await tm.setImmediate();
    at.equal(result.status, 'stopped');
    at.equal(result.failure.message, 'parent stopped');
    at.equal(starts, 0);
    at.equal(child.pauseSignal.resumePromise, null);
    at.equal(as.getState(child.sessionId), 'stopped');
    at.equal(fixture.events.at(-1).type, 'subagent_stopped');
    at.equal(fixture.events.length, 5);
    at.equal(fixture.journal.length, 1);
  } finally {
    sm.disposeSubagents(parent);
  }
}

// A runner which ignores cancellation must not block waiters or overwrite a later child.
async function checkTimeout() {
  var parent = 'timeout-parent';
  var gate = gt.createGate();
  var entered = gt.createGate();
  async function runner(task, config, options) {
    entered.resolve();
    await gate.promise;
    options.sendEvent({ type: 'agent_status', status: 'thinking' });
    return { done: true, content: 'late result' };
  }
  try {
    var first = fx.runChild(parent, runner);
    await entered.promise;
    var waiting = sm.waitForSubagent('worker', parent);
    sm.disposeSubagents(parent);
    at.equal((await waiting).status, 'stopped');
    var next = fx.runChild(parent, runner, 40);
    var result = await next.child.promise;
    at.equal(result.status, 'stopped');
    at.match(result.failure.message, /timeout/);
    gate.resolve();
    await tm.setImmediate();
    at.equal(sm.getSubagent('worker', parent), next.child);
    at.equal(next.child.result, result);
    at.equal(next.events.at(-1).type, 'subagent_stopped');
    at.equal(next.events.length, 2);
    at.equal(next.journal.length, 2);
    at.equal(first.events.length, 2);
  } finally {
    gate.resolve();
    sm.disposeSubagents(parent);
  }
}

ts.test('stop before dispatch releases a queued pause once', checkEarlyStop);
ts.test('dispose and timeout release waiters even with a late result', { timeout: 5000 }, checkTimeout);
