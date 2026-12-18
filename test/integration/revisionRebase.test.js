// ==========================================
// FULL SNAPSHOT REVISION ORDER AND REBASE
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ps from '../../src/extension/manager/chats/preserveStoredConversations.js';

async function verifyRebase() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'rebase-'));
  try {
    var prompt = { msgId: 'one', seq: 1, role: 'user', content: 'initial' };
    var answer = { msgId: 'two', seq: 2, role: 'assistant', thinking: 'thought', content: 'answer' };
    var stored = { id: 'rebase', revision: 5, title: 'current', messages: [prompt, answer] };
    await js.writeFullJsonlConversation(dir, stored);
    var stale = { id: stored.id, revision: 4, title: 'old', messages: [prompt, { msgId: 'three', role: 'user', content: 'new' }] };
    var merged = ps.preserveStoredConversationToolData([stored], [stale])[0];
    await js.writeFullJsonlConversation(dir, merged);
    var restored = await js.readFullJsonlConversation(dir, stored.id);
    at.equal(restored.revision, 6);
    at.equal(restored.title, 'current');
    at.equal(restored.messages[2].seq, 3);
    at.equal(restored.messages[2].content, 'new');
    at.deepEqual(restored.messages[1], answer);
    await at.rejects(js.writeFullJsonlConversation(dir, stored), /Stale/);
    restored.messages.reverse();
    await at.rejects(js.writeFullJsonlConversation(dir, restored), /order/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
ts.test('rebase a new prompt without restoring stale metadata or reordering evidence', verifyRebase);
