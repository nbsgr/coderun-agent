// ==========================================
// CONCURRENT CHAT SNAPSHOT PROTECTION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';

async function verifyConcurrentSave() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'snapshot-'));
  var directory = pa.join(root, 'chats');
  var context = { globalStorageUri: { fsPath: root } };
  try {
    for (var storageFormat of ['legacy', 'jsonl_v1']) {
      var id = 'chat_' + storageFormat;
      var stale = { id, storageFormat, messages: [{ role: 'user', msgId: 'u', content: 'original' }] };
      await ca.saveConversationFileAtomic(directory, stale);
      var fresh = structuredClone(stale);
      fresh.messages.push({ role: 'assistant', msgId: 'a', content: 'answer', thinking: 'reason' });
      fresh.messages.push({ role: 'tool', msgId: 't', tool_call_id: 'id', tool_name: 'test', arguments: { a: 1 }, content: 'output', result: { status: 'completed', stdout: 'full' } });
      var results = await Promise.allSettled([ca.saveConversationFileAtomic(directory, fresh), ca.saveConversationFileAtomic(directory, stale)]);
      at.equal(results[0].status, 'fulfilled');
      at.equal(results[1].status, 'rejected');
      var partial = structuredClone(fresh);
      delete partial.messages[2].result.stdout;
      await ca.saveConversationFileAtomic(directory, partial);
      var restored = await ca.loadSingleOffloadedConversation(context, id);
      at.deepEqual(restored.messages, fresh.messages);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('stale full snapshots cannot overwrite committed evidence in either format', verifyConcurrentSave);
