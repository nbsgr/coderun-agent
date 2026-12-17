// ==========================================
// CHECK OUT OF ORDER WEBVIEW EVENTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as cv from '../../src/UI/manager/dashboard/conversationStore.js';
import * as pu from '../../src/UI/manager/dashboard/pendingMutations.js';

function checkReceipts() {
  var prior = globalThis.window;
  var previous = ds.state.conversations;
  var active = ds.state.activeConversationId;
  var chat = { S: {} };
  var alerts = [];
  function alertUser(text) {
    alerts.push(text);
  }
  try {
    globalThis.window = { _chatCtxRegistry: { race: chat }, webviewAlert: alertUser };
    ds.state.activeConversationId = 'race';
    ds.state.conversations = [{ id: 'race', revision: 5, messages: [{ content: 'new' }] }];
    cv.handleSingleConversationLoaded({ conversationId: 'race', conversation: { id: 'race', revision: 3, messages: [] } });
    at.equal(ds.state.conversations[0].revision, 5);
    cv.handleSingleConversationLoaded({ conversationId: 'race', error: 'read failed' });
    at.equal(ds.state.activeConversationId, 'race');
    at.equal(chat.S.commitState, 'Load failed');
    pu.begin('race', 'first');
    pu.begin('race', 'second');
    cv.handleConversationDeltaAck({ conversationId: 'race', mutationId: 'first', committed: false });
    cv.handleConversationDeltaAck({ conversationId: 'race', mutationId: 'second', committed: true, revision: 6 });
    at.equal(chat.S.commitState, 'Save failed');
    at.equal(alerts.length, 2);
    at.equal(pu.pending.has('race'), false);
    cv.applyHostTurnDeltaToStore('race', { type: 'recoveredTurn', revision: 7, totalMessageCount: 2,
      messages: [{ role: 'assistant', msgId: 'reply', seq: 2, content: 'full' }] });
    cv.applyHostTurnDeltaToStore('race', { type: 'recoveredTurn', revision: 6,
      messages: [{ role: 'assistant', msgId: 'reply', seq: 2, content: 'f' }] });
    at.equal(ds.state.conversations[0].revision, 7);
    at.equal(ds.state.conversations[0].messages[1].content, 'full');
  } finally {
    pu.failed.delete('race');
    pu.pending.delete('race');
    ds.state.conversations = previous;
    ds.state.activeConversationId = active;
    globalThis.window = prior;
  }
}
ts.test('stale loads, read failures and overlapping acknowledgements preserve the active draft', checkReceipts);
