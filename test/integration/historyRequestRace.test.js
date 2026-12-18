import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as pu from '../../src/UI/manager/dashboard/pendingMutations.js';
import * as sw from '../../src/UI/manager/chats/slidingWindowController.js';
import * as se from '../../src/UI/manager/chats/chatStreamEngine.js';
import * as host from '../../src/extension/manager/chats/conversationsService.js';
import * as ui from '../../src/UI/controller/dashboard/dashboardHostController.js';

function ignore() {
  return undefined;
}

// Run the webview handlers and host readers against a controlled IPC queue.
async function historyRace() {
  var sent = [];
  var replies = [];
  var rows = [{ role: 'user', seq: 1, msgId: 'u', content: 'first' },
    { role: 'assistant', seq: 2, msgId: 'a', content: 'latest' }];
  var conv = { id: 'race', revision: 5, hasMoreOlder: true, hasMoreNewer: true, windowEndSeq: 1, messages: rows.slice(0, 1) };
  var chat = { convId: conv.id, conversation: conv, model: 'model', S: {}, onStreamStart: ignore,
    input: { value: 'send me', style: {}, classList: { toggle: ignore } } };
  function post(message) {
    sent.push(message);
  }
  function receive(message) {
    replies.push(message);
  }
  function deliver(message) {
    ui.handleWindowMessage({ data: message });
  }
  function read(key, fallback) {
    if (key === 'coderun_conversations') return JSON.stringify([{ id: conv.id, revision: 5, messages: rows }]);
    return fallback;
  }
  function fail() {
    throw new Error('unavailable');
  }
  var view = { postMessage: receive };
  var ctx = { globalState: { get: read } };
  var broken = { globalState: { get: fail } };
  globalThis.window = { VSCODE: true, VSCODE_API: { postMessage: post, setState: ignore },
    _activeChatCtx: chat, webviewAlert: ignore, appendNewerHistoryTurns: ignore, prependOlderHistoryTurns: ignore };
  ds.state.isVsCode = true;
  ds.state.conversations = [conv];
  ds.state.activeConversationId = conv.id;
  at.equal(sw.requestOlderWindowSlice(chat), true);
  await host.loadAndSendOlderTurns(sent.pop(), view, broken);
  deliver(replies.pop());
  at.equal(chat._slidingWin.pendingOlder, false);
  at.equal(sw.requestOlderWindowSlice(chat), true);
  await host.loadAndSendOlderTurns(sent.pop(), view, ctx);
  deliver(replies.pop());
  at.equal(chat._slidingWin.pendingOlder, false);
  at.equal(sw.requestNewerWindowSlice(chat, false), true);
  var page = sent.pop();
  se.doSend(chat);
  var jump = sent.pop();
  at.equal(jump.jumpToLatest, true);
  at.equal(chat.input.value, 'send me');
  await host.loadAndSendNewerTurns(page, view, ctx);
  deliver(replies.pop());
  at.equal(chat._slidingWin.pendingNewer, true);
  at.equal(conv.messages.length, 1);
  await host.loadAndSendNewerTurns(jump, view, broken);
  deliver(replies.pop());
  at.equal(chat._slidingWin.pendingNewer, false);
  at.equal(sent.length, 0);
  se.doSend(chat);
  await host.loadAndSendNewerTurns(sent.pop(), view, ctx);
  var late = replies.pop();
  deliver({ ...late, revision: 4 });
  at.equal(conv.messages.length, 1);
  se.doSend(chat);
  await host.loadAndSendNewerTurns(sent.pop(), view, ctx);
  pu.begin(conv.id, 'draft');
  deliver(replies.pop());
  at.equal(conv.messages.length, 1);
  pu.settle(conv.id, 'draft', false);
  se.doSend(chat);
  await host.loadAndSendNewerTurns(sent.pop(), view, ctx);
  chat.input.value = 'new text';
  deliver(replies.pop());
  at.equal(sent.length, 0);
  at.equal(chat.input.value, 'new text');
  conv.hasMoreNewer = true;
  conv.messages = rows.slice(0, 1);
  se.doSend(chat);
  await host.loadAndSendNewerTurns(sent.pop(), view, ctx);
  var latest = replies.pop();
  deliver(latest);
  deliver(latest);
  at.equal(conv.messages[1].content, 'latest');
  at.equal(sent.length, 1);
  at.equal(sent[0].type, 'startChat');
  at.equal(sent[0].message, 'new text');
  at.equal(sent[0].history.at(-1).content, 'latest');
}
ts.test('history errors release both directions and send waits for the matching latest revision', historyRace);
