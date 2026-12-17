// ==========================================
// CONCURRENT STORAGE AND REVISION REGRESSIONS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from 'node:timers/promises';
import * as wl from '../../src/extension/repository/chats/locking/withConversationLock.js';
import * as ds from '../../src/extension/manager/chats/conversationsService.js';

// Simulate two independent lock clients without relying on the in-process queue.
async function verifyLock() {
  var order = [];
  async function operation() {
    order.push('begin');
    await tm.setTimeout(25);
    order.push('end');
  }
  var key = 'lock-test-' + process.pid;
  await Promise.all([wl.withConversationLock('.', key, operation), wl.withConversationLock('.', key, operation)]);
  at.deepEqual(order, ['begin', 'end', 'begin', 'end']);
}

// A repeated mutation is harmless and a stale destructive request cannot remove messages.
async function verifyInline() {
  var values = {};
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  var context = { globalState: { get, update } };
  var delta = { baseRevision: 0, mutationId: 'one', upsertMessages: [{ role: 'user', msgId: 'a', content: '  exact  ' }] };
  var message = { conversationId: 'revisions', delta };
  var first = await ds.saveConversationDeltaOnHost(message, null, context);
  var second = await ds.saveConversationDeltaOnHost(message, null, context);
  at.equal(first.conversation.revision, 1);
  at.equal(second.conversation.revision, 1);
  var rejected = await ds.saveConversationDeltaOnHost({
    conversationId: 'revisions', delta: { baseRevision: 0, truncateFromSeq: 1 }
  }, null, context);
  at.equal(rejected.ok, false);
  at.equal(JSON.parse(values.coderun_conversations)[0].messages[0].content, '  exact  ');
}
ts.test('independent JSONL operations serialize', { skip: !['win32', 'linux'].includes(process.platform) }, verifyLock);
ts.test('inline revision rejects stale rewind', verifyInline);
