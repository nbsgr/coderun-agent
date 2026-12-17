// ==========================================
// TORN WRITES AND INDEX RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';

// Force two independent reconstructions across the same torn physical tail.
async function verifyRepair() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'index-test-'));
  try {
    var first = { role: 'user', content: 'first', seq: 1, msgId: 'one' };
    var next = { role: 'user', content: 'second', msgId: 'two' };
    await js.writeFullJsonlConversation(root, { id: 'test', messages: [first] });
    await fs.appendFile(pa.join(root, 'test.jsonl'), '{"broken":');
    var delta = { upsertMessages: [next], mutationId: 'm', baseRevision: 0 };
    var saved = await js.applyDeltaToJsonlConversation(root, 'test', delta, ds.applyConversationDeltaToRecord);
    var duplicate = await js.applyDeltaToJsonlConversation(root, 'test', delta, ds.applyConversationDeltaToRecord);
    at.equal(duplicate.head.revision, saved.head.revision);
    await at.rejects(js.applyDeltaToJsonlConversation(root, 'test', {
      baseRevision: 0, truncateFromSeq: 1
    }, ds.applyConversationDeltaToRecord), /Stale/);
    await fs.writeFile(pa.join(root, saved.index.pages[0].file), '[]');
    var restored = await js.readFullJsonlConversation(root, 'test');
    at.equal(restored.messages.length, 2);
    at.equal(restored.messages[1].content, 'second');
    var rebuilt = await js.rebuildJsonlIndexFromDisk(root, 'test');
    await fs.unlink(pa.join(root, rebuilt.pages[0].file));
    at.equal((await js.readFullJsonlConversation(root, 'test')).messages.length, 2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
ts.test('recover missing and corrupt pages after a torn tail', verifyRepair);
