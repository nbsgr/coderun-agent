// ==========================================
// TEST FULL HOST SAVE AND UI REVISION RECEIPT
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';
import * as ui from '../../src/UI/manager/dashboard/conversationStore.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';

async function verifyReceipt() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'receipt-'));
  var dir = pa.join(root, 'chats');
  var previous = ds.state.conversations;
  var values = { coderun_conversations_storage_index: { mode: 'file_offloaded' } };
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update } };
  try {
    var prompt = { role: 'user', msgId: 'first', seq: 1, content: 'initial' };
    var stored = { id: 'full', revision: 7, title: 'retained', messages: [prompt] };
    await js.writeFullJsonlConversation(dir, stored);
    var stale = { id: 'full', revision: 6, title: 'stale', messages: [prompt, { role: 'user', msgId: 'next', content: 'new' }] };
    ds.state.conversations = [stale];
    var result = await cs.saveConversations({ partialConversations: JSON.stringify([stale]) }, context);
    at.equal(result.ok, true);
    ui.handleSnapshotAck(result);
    at.equal(stale.revision, 8);
    var saved = await js.readFullJsonlConversation(dir, 'full');
    at.equal(saved.title, 'retained');
    at.equal(saved.messages[1].content, 'new');
  } finally {
    ds.state.conversations = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('host rebases before assigning sequences and returns the saved revision', verifyReceipt);
