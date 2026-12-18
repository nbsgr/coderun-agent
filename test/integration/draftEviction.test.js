import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as cv from '../../src/UI/manager/dashboard/conversationStore.js';
import * as pu from '../../src/UI/manager/dashboard/pendingMutations.js';
import * as host from '../../src/extension/manager/chats/conversationsService.js';
import * as cc from '../../src/extension/controller/chats/conversationsController.js';
import * as ui from '../../src/UI/controller/dashboard/dashboardHostController.js';

// Commit real snapshots through the debounced writer, including two saves for one chat.
async function draftEviction() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'draft-cache-'));
  var values = {};
  var outgoing = [];
  var received = [];
  function get(key, fallback) {
    return values[key] ?? fallback;
  }
  function update(key, value) {
    values[key] = value;
  }
  function send(message) {
    outgoing.push(message);
  }
  function postMessage(message) {
    received.push(message);
    ui.handleWindowMessage({ data: message });
  }
  function ignore() {
    return undefined;
  }
  var ctx = { globalStorageUri: { fsPath: root }, globalState: { get, update } };
  var webview = { postMessage };
  try {
    globalThis.window = { VSCODE_API: { postMessage: send, setState: ignore },
      _coderunStorageBudget: { webviewCacheMaxBytes: 1 }, webviewAlert: ignore };
    ds.state.isVsCode = true;
    var saved = { id: 'saved', title: 'first', messages: [{ role: 'user', content: 'keep' }] };
    var pending = { id: 'pending', messages: [{ role: 'user', content: 'pending' }] };
    var failed = { id: 'failed', messages: [{ role: 'user', content: 'rejected' }] };
    ds.state.conversations = [saved, pending, failed];
    cv.saveConversations(saved.id);
    saved.title = 'second';
    cv.saveConversations(saved.id);
    at.equal(pu.pending.get(saved.id).size, 2);
    cv.saveConversations(pending.id, { upsertMessages: pending.messages });
    cv.saveConversations(failed.id, { upsertMessages: failed.messages });
    var rejected = outgoing.pop().delta;
    cv.handleConversationDeltaAck({ conversationId: failed.id, mutationId: rejected.mutationId, committed: false });
    at.equal(cv.enforceInactiveConversationCacheCap('other'), 0);
    for (var message of outgoing.slice(0, 2)) await cc.handleSaveConversations(message, ctx, webview);
    var flush = await host.flushDirtyConversations(ctx);
    at.equal(flush.result.ok, true);
    at.equal(received.at(-1).receipts.length, 2);
    at.equal(pu.hasDraft(saved.id), false);
    at.equal(cv.enforceInactiveConversationCacheCap('other'), 1);
    at.equal(saved.isSummaryOnly, true);
    at.equal(pending.messages[0].content, 'pending');
    at.equal(failed.messages[0].content, 'rejected');
    cv.handleSingleConversationLoaded({ conversationId: failed.id, conversation: { id: failed.id, messages: [] } });
    at.equal(ds.state.conversations[2], failed);
    cv.handleConversationDeltaAck({ conversationId: pending.id, mutationId: outgoing[2].delta.mutationId, committed: true });
    at.equal(cv.enforceInactiveConversationCacheCap('other'), 1);
    at.equal(pending.isSummaryOnly, true);
    at.equal(failed.messages[0].content, 'rejected');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('inactive eviction waits for snapshot and delta acknowledgements and preserves rejected drafts', draftEviction);
