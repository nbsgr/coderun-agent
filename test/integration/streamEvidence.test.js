// ==========================================
// CHECK INDEPENDENT RESPONSE AND FALLBACK TOOL PARSING
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as se from '../../src/extension/manager/agent/resolveStreamEvidence.js';
import * as rs from '../../src/extension/manager/subagents/restoreChildSession.js';

function checkEvidence() {
  var chunks = [{ content: '{"name":"lookup","arguments":{"id":1}}', thinking: 'complete' }];
  var snapshot = { content: '', thinking: 'com', fallbackCalls: ['lookup'] };
  at.deepEqual(se.resolveStreamEvidence(chunks, snapshot, [], 1), { content: '', thinking: 'complete' });
  var events = [{ type: 'chunk', data: { iteration: 1, chunk: { content: 'whole answer', thinking: 'whole thought' } } },
    { type: 'child_iteration', data: { iteration: 1, content: 'whole', thinking: '' } }];
  var restored = rs.restoreChildSession('parent', 'child', events);
  var response = restored.trace.steps[0].llmCall;
  at.equal(response.thinking, 'whole thought');
  at.equal(response.content, 'whole answer');
}
ts.test('stream evidence survives short child snapshots without displaying fallback JSON', checkEvidence);
