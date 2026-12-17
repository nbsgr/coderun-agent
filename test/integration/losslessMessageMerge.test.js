// ==========================================
// CANONICAL RECORD REGRESSIONS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';

// Reproduce a stale webview patch after the provider completed a turn.
function verifyProtectedResponse() {
  var original = { msgId: 'a', seq: 1, role: 'assistant', content: 'full response',
    thinking: 'original reasoning', signatures: { 0: 'signed' } };
  var stale = { msgId: 'a', role: 'assistant', content: 'full', thinking: 'ori', signatures: {} };
  var result = ds.applyConversationDeltaToRecord({ id: 'c', messages: [original] }, { upsertMessages: [stale] });
  at.equal(result.conversation.messages[0].thinking, original.thinking);
  at.equal(result.conversation.messages[0].content, original.content);
  at.deepEqual(result.conversation.messages[0].signatures, original.signatures);
  at.equal(result.conflicts.length, 1);
}

ts.test('stale patches cannot shorten signed assistant messages', verifyProtectedResponse);
