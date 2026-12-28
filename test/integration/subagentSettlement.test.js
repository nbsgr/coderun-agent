// ==========================================
// SUBAGENT TERMINAL TRANSITIONS AND RESULT CONSISTENCY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sm from '../../src/extension/agents/subagents/subagentManager.js';
import * as as from '../../src/extension/agents/state/agentState.js';
import * as fx from '../fixtures/subagents/runChild.js';

// Some providers only return a status and never transition the runtime.
async function checkStatusOnly() {
  var parent = 'status-only';
  async function runner() {
    return { status: target };
  }
  try {
    for (var target of ['interrupted', 'error']) {
      var child = fx.runChild(parent, runner).child;
      var result = await child.promise;
      at.equal(result.status, target === 'error' ? 'failed' : target);
      at.equal(result.success, false);
      at.equal(child.identity.execution, 'async');
    }
  } finally {
    sm.disposeSubagents(parent);
  }
}

ts.test('status-only failures never become successful child results', checkStatusOnly);

// The actual agent loop publishes its terminal state before returning to the runner.
async function checkTerminalPaths() {
  var parent = 'settlement-parent';
  var target;
  async function runLoop(task, config, options) {
    var id = options.sessionId;
    options.sendEvent({ type: 'tool_call', id: 'tool' });
    options.sendEvent({ type: 'tool_result', toolCallId: 'tool' });
    options.sendEvent({ type: 'tool_result', toolCallId: 'tool' });
    as.transition(target, id);
    if (target === 'failed') throw new Error('provider failed');
    return { content: 'child output', done: target === 'completed', maxReached: target === 'max_iterations' };
  }
  try {
    for (target of ['completed', 'failed', 'max_iterations', 'cancelled', 'stopped']) {
      var fixture = fx.runChild(parent, runLoop);
      var child = fixture.child;
      var result = await child.promise;
      at.equal(result.status, target);
      at.equal(result.success, target === 'completed');
      at.equal(result.tools_executed, 1);
      at.equal(as.getState(child.sessionId), target);
      at.equal(sm.listSubagents(parent)[0].status, target);
      at.equal(fixture.journal.length, 2);
      at.equal(fixture.journal[1].type, 'child_result');
      at.equal(fixture.journal[1].data.status, target);
      at.equal(fixture.events.at(-1).result, result);
      at.equal(fixture.events.at(-1).subagentSessionId, child.sessionId);
      at.deepEqual(sm.stopSubagents(parent), []);
      at.equal(await sm.waitForSubagent('worker', parent), result);
      at.throws(rejectLateResume, /finished/);
      if (target !== 'stopped') at.throws(rejectLateStop, /finished/);
      at.equal(child.status, target);
    }
  } finally {
    sm.disposeSubagents(parent);
  }
  function rejectLateResume() {
    sm.resumeSubagent('worker', parent);
  }
  function rejectLateStop() {
    sm.stopSubagent('worker', parent, 'late stop');
  }
}

ts.test('loop and runner agree on every terminal state without reopening the child', checkTerminalPaths);
