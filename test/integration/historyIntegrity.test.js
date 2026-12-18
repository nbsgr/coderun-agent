// ==========================================
// CHAT HISTORY RECOVERY REGRESSIONS
// ==========================================
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';

// Exercise physical recovery without touching extension storage.
async function verifyHistory() {
  var dir = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-history-'));
  try {
    var messages = [];
    for (var i = 1; i <= 1025; i++) {
      messages.push({ role: 'user', seq: i, msgId: 'm' + i, content: '  \u03bb\n' + i + '  ' });
    }
    var revision = 0;
    for (var count of [511, 512, 513, 1024]) {
      var base = { id: 'history', revision, messages: messages.slice(0, count), compactCheckpoint: { compactedUpToSeq: 4 } };
      await js.writeFullJsonlConversation(dir, base);
      var saved = await js.applyDeltaToJsonlConversation(dir, base.id, { upsertMessages: [messages[count]] }, ds.applyConversationDeltaToRecord);
      revision = saved.head.revision;
      await at.rejects(js.writeFullJsonlConversation(dir, base), /Stale conversation revision/);
      var total = 0;
      for (var page of saved.index.pages) total += page.count;
      at.equal(total, count + 1);
      at.equal(saved.index.entryCount, total);
    }
    var revised = Object.assign({}, messages[0], { content: 'revised original text' });
    var blocked = await js.applyDeltaToJsonlConversation(dir, 'history', { upsertMessages: [revised] }, ds.applyConversationDeltaToRecord);
    at.equal(blocked.conflicts[0].reason, 'protected_prompt');
    await js.applyDeltaToJsonlConversation(dir, 'history', {
      editMessageId: revised.msgId, baseRevision: blocked.head.revision, upsertMessages: [revised]
    }, ds.applyConversationDeltaToRecord);
    var rewind = await js.applyDeltaToJsonlConversation(dir, 'history', { truncateFromSeq: 4 }, ds.applyConversationDeltaToRecord);
    at.equal(rewind.head.compactCheckpoint, null);
    var rebuilt = await js.rebuildJsonlIndexFromDisk(dir, 'history');
    at.equal(rebuilt.entryCount, 3);
    var restored = await js.readFullJsonlConversation(dir, 'history');
    at.equal(restored.messages[0].content, revised.content);
    at.equal(restored.messages[0].contentVersions[0].content, messages[0].content);
    at.equal(restored.messages[2].content, messages[2].content);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// Simulate a stale debounced full save alongside a deletion.
async function verifyDeletion() {
  var values = { coderun_conversations: JSON.stringify([{ id: 'a', messages: [] }, { id: 'b', messages: [] }]) };
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalState: { get, update } };
  cs.scheduleHostSaveConversations({ conversations: values.coderun_conversations }, context, 1000);
  await cs.deleteConversationOnHost(context, 'a');
  await cs.flushDirtyConversations(context);
  var stored = JSON.parse(values.coderun_conversations);
  at.equal(stored.length, 1);
  at.equal(stored[0].id, 'b');
}

ts.test('full pages and rewinds survive physical recovery', verifyHistory);
ts.test('pending saves respect deletion', verifyDeletion);
