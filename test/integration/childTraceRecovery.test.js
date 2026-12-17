// ==========================================
// CHECK CHILD TRACE SELECTION AND RESTORATION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as rs from '../../src/extension/manager/subagents/restoreChildSession.js';
import * as pt from '../../src/UI/manager/subagents/preferChildTrace.js';
import * as ct from '../../src/UI/manager/subagents/renderChildTimeline.js';
import * as tr from '../../src/extension/manager/traces/traceRedactor.js';

function checkChild() {
  var disk = { sessionId: 's', parentSessionId: 'p', completedAt: 9, status: 'interrupted', steps: [] };
  var snapshot = { ...disk, status: 'completed', completedAt: 3,
    steps: [{ stepIndex: 1, llmCall: { content: 'first', signatures: { 0: 'signature', 1: 'other' } } }],
    finalResponse: { text: 'firstlast' } };
  var events = [{ type: 'child_snapshot', data: { trace: snapshot } },
    { type: 'chunk', data: { iteration: 1, chunk: { signature: 'sig', blockIndex: 0 } } },
    { type: 'chunk', data: { iteration: 1, chunk: { signature: 'conflict', blockIndex: 1 } } },
    { type: 'child_iteration', data: { iteration: 2, content: 'last', thinking: 'reason' } },
    { type: 'tool_result', data: { iteration: 2, tcId: 'tool', toolName: 'lookup', result: { status: 'failed' } } }];
  var child = rs.restoreChildSession('p', 's', events, null, disk);
  at.equal(child.trace.steps.length, 2);
  at.equal(child.result.success, true);
  at.equal(child.completedAt, 3);
  at.deepEqual(child.trace.steps[0].llmCall.signatures, { 0: 'signature', 1: 'other' });
  at.equal(child.trace.steps[0].llmCall.signatureConflicts[1], 'conflict');
  at.equal(child.trace.steps[1].llmCall.thinking, 'reason');
  at.equal(child.trace.steps[1].toolCalls[0].success, false);
  at.equal(ct.remainingResponse(child.trace.steps, child.result.content), '');
  at.equal(pt.preferChildTrace(child.trace, { ...disk, status: 'interrupted', completedAt: 9 }), false);
  at.equal(disk.steps.length, 0);
}

function checkSharedFields() {
  var args = { file: 'sample', password: 'private' };
  var original = { input: args, rawResult: { args } };
  original.cycle = original;
  var safe = tr.redactSensitiveData(original);
  at.deepEqual(safe.rawResult.args, { file: 'sample', password: '[REDACTED]' });
  at.equal(safe.cycle, '[Circular]');
}
ts.test('complete snapshot and iteration-only records survive sparse disk traces', checkChild);
ts.test('shared arguments survive redaction while credentials and cycles stay masked', checkSharedFields);
