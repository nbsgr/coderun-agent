// ==========================================
// CHILD RESPONSE REPLAY BY SESSION ID
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ot from '../../src/extension/repository/chats/journal/observeTurn.js';
import * as rt from '../../src/extension/manager/chats/recovery/reconcileRecoveredTools.js';

// A sibling finishing first does not own the response. Preserve exact child output or mark interruption.
function verifyChildReplay() {
  for (var ambiguous of [false, true]) {
    var manifest = ot.createManifest('main');
    var agents = [];
    for (var sessionId of ['first', 'second']) {
      var id = ambiguous || sessionId === 'second' ? 'wanted' : 'other';
      agents.push({ id, sessionId });
      ot.observeTurn(manifest, 'child_result', {
        sessionId, status: 'completed', loopResult: { content: '  ' + sessionId + '\n', thinking: 'reason' }
      });
    }
    var parent = { role: 'assistant', msgId: 'parent', tool_calls: [
      { id: 'list', function: { name: 'subagents_list' } },
      { id: 'child', function: { name: 'subagent_response', arguments: '{"id":"wanted"}' } }
    ] };
    var list = { role: 'tool', msgId: 'list', tool_call_id: 'list', result: { subagents: agents } };
    var state = { run: 'main', manifest, partial: new Map(), batches: [],
      messages: new Map([['parent', parent], ['list', list]]) };
    rt.reconcileRecoveredTools(state);
    var rows = Array.from(state.messages.values());
    at.equal(rows.length, 3);
    at.equal(rows[2].tool_call_id, 'child');
    at.equal(rows[2].result.status, ambiguous ? 'interrupted' : 'completed');
    if (!ambiguous) {
      at.equal(rows[2].content, '  second\n');
      at.equal(rows[2].result.result.thinking, 'reason');
    }
  }
}

ts.test('restore child response only from a unique linked session', verifyChildReplay);
