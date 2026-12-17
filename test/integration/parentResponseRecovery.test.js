// ==========================================
// CHECK STREAM EVIDENCE THROUGH RESTART
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ev from '../../src/extension/manager/chats/recovery/recoverEvent.js';
import * as rt from '../../src/extension/manager/chats/recovery/reconcileRecoveredTools.js';
import * as vt from '../../src/extension/manager/chats/commit/verifyTurn.js';

// Compare interrupted replay with the completed turn contract.
function checkResponseRecovery() {
  for (var withHistory of [false, true]) {
    var state = { messages: new Map(), partial: new Map(), batches: [] };
    var base = { conversationId: 'parent', runId: 'run', time: 1 };
    for (var chunk of [{ thinking: 'native ', signature: 's' }, { content: '<thi' },
      { content: 'nk>reason</think>answer', signature: 'ig' }]) {
      ev.recoverEvent(state, { ...base, type: 'chunk', payload: { sessionId: 'parent', iteration: 1, chunk } });
    }
    // A truncated normalized record must not erase independent stream evidence.
    ev.recoverEvent(state, { ...base, type: 'parent_iteration', payload: { iteration: 1, content: 'a', thinking: '' } });
    var incomplete = { role: 'assistant', iteration: 1, msgId: 'row', content: 'a' };
    at.throws(function verifyIncomplete() {
      vt.verifyTurn([incomplete], state.manifest);
    }, /content mismatch/);
    if (withHistory) ev.recoverEvent(state, { ...base, type: 'history', payload: [incomplete] });
    rt.reconcileRecoveredTools(state);
    var messages = Array.from(state.messages.values());
    at.equal(messages.length, 1);
    at.equal(messages[0].thinking, 'native reason');
    at.equal(messages[0].content, 'answer');
    at.equal(messages[0].signatures[0], 'sig');
    vt.verifyTurn(messages, state.manifest);
  }
}
ts.test('interrupted and shortened parent responses preserve reasoning and signatures', checkResponseRecovery);
