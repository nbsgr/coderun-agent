// ==========================================
// CHECK SNAPSHOT ORDER AND USAGE DELTA ISOLATION
// ==========================================
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';
import * as vs from '../../src/extension/manager/chats/merge/verifySnapshot.js';

async function verifyProfile(t) {
  var dir = fs.mkdtempSync(pa.join(os.tmpdir(), 'cr-profile-'));
  function cleanup() { fs.rmSync(dir, { recursive: true, force: true }); }
  t.after(cleanup);
  var prompt = { role: 'user', content: 'Plan', msgId: 'user-1', seq: 1 };
  var chat = { id: 'profile-plan', messages: [prompt] };
  var values = { coderun_conversations: JSON.stringify([chat]) };
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalState: { get, update }, globalStorageUri: { scheme: 'vscode-userdata', fsPath: dir } };
  var answer = { role: 'assistant', content: 'Done', msgId: 'reply-1', completedPlan: { revision: 1, text: 'Review' } };
  var delta = { conversationId: chat.id, delta: { upsertMessages: [answer] } };
  var results = await Promise.all([cs.saveConversations({ conversations: [chat] }, context), cs.saveConversationDeltaOnHost(delta, null, context)]);
  at.ok(results[0].ok && results[1].ok);
  at.equal(values.coderun_conversations_storage_index.mode, 'file_offloaded');
  var restored = JSON.parse(await ca.loadStoredConversationsUnified(context))[0];
  at.equal(restored.messages.length, 2);
  at.equal(restored.messages[0].msgId, prompt.msgId);
  at.deepEqual(restored.messages[1].completedPlan, answer.completedPlan);
}

ts.test('Local VS Code profile preserves approved revisions across the first disk migration', verifyProfile);

function verifyOrder() {
  var stored = { id: 'image', revision: 3, messages: [
    { msgId: 'p', seq: 3, role: 'user', content: [{ type: 'text', text: 'image' }] }
  ] };
  var draft = structuredClone(stored);
  draft.revision--;
  draft.messages.push({ msgId: 'new', role: 'user', content: 'next' });
  vs.verifySnapshot(stored, draft);
  at.equal(draft.messages[1].seq, 4);
  draft.revision = 3;
  draft.messages[1].seq = 2;
  function invalidOrder() { vs.verifySnapshot(stored, draft); }
  at.throws(invalidOrder, /order/);
}

async function verifyScheduling() {
  var values = {};
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalState: { get, update } };
  var chat = { id: 'pending', messages: [{ role: 'user', msgId: 'first', content: 'hello' }] };
  cs.scheduleHostSaveConversations({ partialConversations: JSON.stringify([chat]) }, context);
  chat.messages.push({ role: 'user', msgId: 'second', content: 'later' });
  cs.scheduleHostSaveConversations({ conversations: JSON.stringify([chat]) }, context);
  await cs.saveConversationDeltaOnHost({ conversationId: chat.id, delta: { usage: { total_tokens: 5 } } }, null, context);
  await cs.flushDirtyConversations(context);
  var saved = JSON.parse(values.coderun_conversations)[0];
  at.equal(saved.messages[1].content, 'later');
  at.equal(saved.usage.total_tokens, 5);
  await cs.deleteConversationOnHost(context, chat.id);
  var result = await cs.saveConversations({ conversations: JSON.stringify([saved]) }, context);
  at.equal(result.ok, false);
  at.deepEqual(JSON.parse(values.coderun_conversations), []);
}
ts.test('structured stale prompts rebase while descending sequences fail', verifyOrder);
ts.test('new snapshots precede usage and cannot resurrect deleted inline chats', verifyScheduling);

function verifyLegacyPrompt() {
  var stored = { id: 'legacy', revision: 3, messages: [
    { msgId: 'p', seq: 1, role: 'user', content: [{ type: 'text', text: 'image' }] }
  ] };
  for (var revision of [2, 3]) {
    var draft = structuredClone(stored);
    draft.revision = revision;
    delete draft.messages[0].msgId;
    draft.messages.push({ msgId: 'second', role: 'user', content: 'follow up' });
    vs.verifySnapshot(stored, draft);
    at.deepEqual(draft.messages[0], stored.messages[0]);
    at.equal(draft.messages[1].content, 'follow up');
  }
}
ts.test('legacy structured prompts retain the host ID at current and stale revisions', verifyLegacyPrompt);
