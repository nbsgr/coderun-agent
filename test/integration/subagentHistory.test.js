// ==========================================
// TARGET ONLY THE ACTIVE CHILD LAUNCH
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as hr from '../../src/UI/manager/tools/historyStatusReconciler.js';
import * as hu from '../../src/extension/agents/subagents/subagentHistoryUpdater.js';

// Reload must match an explicit wait to the correct execution of a reusable name.
function checkWaitHistory() {
  var launch = { agentId: 'worker', status: 'running', subagentSessionId: 'new' };
  var messages = [
    { role: 'tool', tool_name: 'spawn_subagent', result: launch },
    { role: 'tool', tool_name: 'wait_for_subagent', result: { agentId: 'worker', success: false } },
    { role: 'tool', tool_name: 'subagent_response', result: { agentId: 'worker', subagentSessionId: 'old', status: 'completed' } }
  ];
  at.equal(hr.resolveHistoryToolStatus(messages, 0, 'spawn_subagent', {}, launch, true), 'running');
  at.equal(hr.resolveHistoryToolStatus(messages, 0, 'spawn_subagent', {}, launch, false), 'interrupted');
  messages.push({ role: 'tool', tool_name: 'wait_for_subagent', result: {
    agentId: 'worker', subagentSessionId: 'new', status: 'cancelled'
  } });
  at.equal(hr.resolveHistoryToolStatus(messages, 0, 'spawn_subagent', {}, launch, false), 'cancelled');
}

ts.test('history ignores stale sessions and invalid waits', checkWaitHistory);

// A prefix match or a reused ID must not rewrite another launch.
function checkLaunchHistory() {
  var messages = [
    { role: 'tool', tool_name: 'spawn_subagent', result: { agentId: 'worker-10', status: 'completed' } },
    { role: 'tool', tool_name: 'spawn_subagent', result: { agentId: 'worker-1', status: 'running' } },
    { role: 'tool', tool_name: 'resume_subagent', args: { id: 'worker-10' }, result: { status: 'paused' } }
  ];
  var outcome = { status: 'max_iterations', success: false };
  at.equal(hu.markSubagentLaunchMessageSettled(messages, 'worker-10', outcome), true);
  at.equal(messages[0].result.status, 'completed');
  at.equal(messages[1].result.status, 'running');
  at.equal(messages[2].result.status, 'max_iterations');
  at.equal(messages[2].result.success, false);
  messages.push({ role: 'tool', tool_name: 'subagent_response', result: { agentId: 'worker-10', status: 'max_iterations' } });
  at.equal(hr.resolveHistoryToolStatus(messages, 1, 'spawn_subagent', {}, messages[1].result, true), 'running');
  at.equal(hr.resolveHistoryToolStatus(messages, 2, 'resume_subagent', messages[2].args, messages[2].result, false), 'max_iterations');
  at.equal(hu.markSubagentLaunchMessageSettled(messages, 'worker-10', { status: 'completed' }), false);
}

ts.test('settle only the exact active launch and preserve its terminal reason', checkLaunchHistory);
