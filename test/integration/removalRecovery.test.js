// ==========================================
// CHECK BUSY JOURNALS AND BATCH DELETION RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import * as ur from 'node:url';
import * as cr from 'node:crypto';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';

async function verifyRemoval() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'clear-recovery-'));
  var dir = pa.join(root, 'chats');
  var context = { globalStorageUri: { fsPath: root } };
  var rows = [{ role: 'user', msgId: 'p', seq: 1, content: 'question' },
    { role: 'tool', msgId: 't', seq: 2, tool_call_id: 'call', tool_name: 'read', content: 'x'.repeat(80000) }];
  var writer;
  try {
    for (var id of ['first', 'second']) await js.writeFullJsonlConversation(dir, { id, messages: rows });
    writer = await oj.openTurnJournal(context, 'second', cr.randomUUID());
    await at.rejects(ca.deleteOffloadedConversationFile(context, 'second'), /running chat/);
    await at.rejects(ca.clearAllOffloadedConversationFiles(context), /running chat/);
    at.deepEqual((await js.readFullJsonlConversation(dir, 'second')).messages, rows);
    await writer.close(true);
    var script = ur.fileURLToPath(new URL('../helpers/interruptRemoval.js', import.meta.url));
    var child = cp.spawnSync(process.execPath, [script, root], { timeout: 20000, encoding: 'utf8' });
    at.equal(child.status, 73, child.stderr || child.error?.message);
    var restored = await ca.reconcileChatDirectoryMeta(context.globalStorageUri);
    at.equal(restored.metas.length, 2);
    for (var key of ['first', 'second']) {
      at.deepEqual((await js.readFullJsonlConversation(dir, key)).messages, rows);
      await js.writeFullJsonlConversation(dir, { id: key, messages: rows });
    }
    at.equal((await fs.readdir(pa.join(dir, 'journal'))).length, 1);
    await ca.clearAllOffloadedConversationFiles(context);
    await at.rejects(oj.openTurnJournal(context, 'second', cr.randomUUID()), /deleted/);
  } finally {
    await writer?.close(false);
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('busy writers veto removal and interrupted clear restores every chat and blob', verifyRemoval);
