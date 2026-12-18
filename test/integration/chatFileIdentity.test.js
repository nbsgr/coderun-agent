// ==========================================
// COLLIDING LEGACY AND JSONL CHAT IDENTITIES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';

async function verifyIdentity() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'identity-'));
  var directory = pa.join(root, 'chats');
  var context = { globalStorageUri: { fsPath: root } };
  try {
    await fs.mkdir(directory);
    var old = { id: 'chat:a', messages: [{ role: 'user', content: 'original' }] };
    await fs.writeFile(pa.join(directory, 'chat_a.json'), JSON.stringify(old));
    for (var id of ['chat/a', 'chat_a', 'Chat_A', 'CON', '../a']) {
      await js.writeFullJsonlConversation(directory, { id, messages: [{ role: 'user', content: id }] });
      await fs.unlink(js.resolveJsonlPaths(directory, id).metaPath);
    }
    var state = await ca.reconcileChatDirectoryMeta(context.globalStorageUri);
    at.equal(state.metas.length, 6);
    await ca.deleteOffloadedConversationFile(context, 'chat/a');
    for (var remaining of ['chat_a', 'Chat_A', 'CON', '../a', 'chat:a']) {
      var restored = await ca.loadSingleOffloadedConversation(context, remaining);
      at.equal(restored.id, remaining);
      at.equal(restored.messages[0].content, remaining === old.id ? 'original' : remaining);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('colliding IDs survive metadata rebuild and independent deletion', verifyIdentity);
