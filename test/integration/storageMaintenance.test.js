// ==========================================
// LEGACY IDENTITIES AND DELETE FAILURE RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as md from 'node:module';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';

async function verifyMaintenance() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'maintenance-'));
  var dir = pa.join(root, 'chats');
  var context = { globalStorageUri: { fsPath: root } };
  var legacy = { messages: [{ role: 'user', content: 'x'.repeat(12000) }], id: 'chat:a' };
  var unlink = fs.default.unlink;
  async function denyDelete(path) {
    if (path.endsWith('chat_a.json')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return unlink(path);
  }
  try {
    await fs.mkdir(dir);
    await fs.writeFile(pa.join(dir, 'chat_a.json'), JSON.stringify(legacy));
    at.deepEqual(await ca.loadSingleOffloadedConversation(context, legacy.id), legacy);
    var sibling = { id: 'chat_a', messages: [] };
    await js.writeFullJsonlConversation(dir, sibling);
    fs.default.unlink = denyDelete;
    md.syncBuiltinESMExports();
    await at.rejects(ca.deleteOffloadedConversationFile(context, legacy.id), /locked/);
    fs.default.unlink = unlink;
    md.syncBuiltinESMExports();
    at.deepEqual(await ca.loadSingleOffloadedConversation(context, legacy.id), legacy);
    await ca.clearAllOffloadedConversationFiles(context);
    await at.rejects(js.writeFullJsonlConversation(dir, sibling), /deleted/);
    at.equal((await ca.reconcileChatDirectoryMeta(context.globalStorageUri)).metas.length, 0);
  } finally {
    fs.default.unlink = unlink;
    md.syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('late legacy IDs remain readable and failed deletions are reported', verifyMaintenance);
