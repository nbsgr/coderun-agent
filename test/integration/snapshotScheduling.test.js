// ==========================================
// CHECK SNAPSHOT ORDER AND USAGE DELTA ISOLATION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';
import * as vs from '../../src/extension/manager/chats/merge/verifySnapshot.js';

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
