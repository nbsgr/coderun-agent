// ==========================================
// VERIFY AUTHORITATIVE SNAPSHOTS AND COMPLEMENTARY TRACE UPDATES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cc from '../../src/UI/manager/subagents/mergeChildCache.js';
import * as sh from '../../src/UI/manager/subagents/subagentSessionHelpers.js';

function checkCache() {
  var key = 'coderun_subagent_traces_fixture';
  var original = { sessionId: 'child', status: 'completed', finalResponse: { text: 'answer' },
    steps: [{ stepIndex: 1, llmCall: { thinking: 'thought' }, toolCalls: [{ id: 'one', input: { path: 'a' } }] }] };
  var update = { sessionId: 'child', status: 'completed', finalResponse: { text: '' },
    steps: [{ stepIndex: 1, toolCalls: [{ id: 'one', rawResult: { result: 'output' } }] }] };
  cc.mergeChildCache('fixture', false, [original]);
  cc.mergeChildCache('fixture', false, [update], true);
  // Even a newer terminal snapshot can contain empty nested projections.
  cc.mergeChildCache('fixture', false, [{ ...update, completedAt: 99,
    steps: [{ stepIndex: 1, toolCalls: [{ id: 'one', input: {}, rawResult: {} }] }] }], true);
  cc.mergeChildCache('fixture', false, []);
  var row = JSON.parse(sh.readDashboardSubagentStorage(key))[0];
  at.equal(row.finalResponse.text, 'answer');
  at.equal(row.steps[0].llmCall.thinking, 'thought');
  at.equal(row.steps[0].toolCalls[0].rawResult.result, 'output');
  at.equal(row.steps[0].toolCalls[0].input.path, 'a');
  cc.mergeChildCache('fixture', false, [], true);
  at.deepEqual(JSON.parse(sh.readDashboardSubagentStorage(key)), []);
}
ts.test('preserve child evidence and prune absent rows only for full snapshots', checkCache);
