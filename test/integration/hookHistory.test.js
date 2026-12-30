// ==========================================
// HOOK TRANSCRIPT ORDER AND LATE CHILD RESULTS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as cr from 'node:crypto';
import * as oj from '../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as rj from '../../src/extension/manager/chats/recoverTurnJournals.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as er from '../../src/extension/manager/subagents/subagentEventRouter.js';
import * as th from '../../src/extension/manager/chats/trackTurnHistory.js';
import * as hr from '../../src/extension/manager/chats/hookHistory.js';
import * as ds from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as hp from '../../src/UI/manager/hooks/hookProgress.js';

function apply(chat, state) {
  var patch = hr.patch(state);
  var result = ds.applyConversationDeltaToRecord(chat, { upsertMessages: [patch] });
  at.deepEqual(result.conflicts, []);
  return result.conversation;
}

function history() {
  var prompt = { role: 'user', msgId: 'question', seq: 1, content: 'Check these files' };
  var chat = { id: 'hook-test', messages: [prompt] };
  var state = { promptId: prompt.msgId, hooks: new Map(), messages: new Map() };
  state.messages.set('tool', { role: 'assistant', msgId: 'card' });
  function update(index, status) {
    var event = { hook: { executionId: 'hook-' + index, status, timestamp: new Date(index * 1000).toISOString(), root: 'local' } };
    hr.track(state, event);
    at.equal(event.hookPromptId, prompt.msgId);
    at.equal(event.hook.afterMessage, 'card');
    at.equal(event.hook.root, undefined);
  }
  for (var i = 0; i < 18; i++) update(i, 'running');
  for (var j = 17; j > 0; j--) update(j, 'passed');
  chat = apply(chat, state);
  at.equal(chat.messages[0].hookRuns.length, 17);
  var continuation = { promptId: prompt.msgId, hooks: new Map(), messages: new Map() };
  hr.track(continuation, { eventId: 'retry', hook: { status: 'failed', timestamp: new Date(20000).toISOString() } });
  chat = apply(chat, continuation);
  update(0, 'cancelled');
  chat = apply(apply(chat, state), state);
  at.equal(chat.messages.length, 1);
  at.equal(chat.messages[0].content, prompt.content);
  at.equal(chat.messages[0].seq, 1);
  var rows = hp.rowsFor(JSON.parse(JSON.stringify(chat.messages[0])));
  at.equal(rows.length, 19);
  for (var k = 0; k < 18; k++) at.equal(rows[k].executionId, 'hook-' + k);
  at.equal(rows[0].status, 'cancelled');
  at.equal(rows[18].executionId, 'retry');
  at.equal(apply({ id: chat.id, messages: [] }, state).messages.length, 0);
}

ts.test('One prompt retains all hook runs in start order across Continue, replay and late results', history);

function switchChats() {
  var previous = globalThis.window;
  var a = { msgId: 'shared', role: 'user' };
  var b = { ...a };
  var first = { conversation: { messages: [a] } };
  var second = { conversation: { messages: [b] } };
  globalThis.window = { _chatCtxRegistry: { first, second } };
  try {
    var event = { rootSessionId: 'first', sessionId: 'second', hookPromptId: 'shared', hook: { executionId: 'one', status: 'running' } };
    hp.receive(event);
    var copy = { ...a, hookRuns: [{ executionId: 'two', status: 'passed' }] };
    first.conversation.messages = [copy, { role: 'user', msgId: 'next' }];
    at.equal(hp.rowsFor(copy, 'first').length, 2);
    at.equal(hp.rowsFor(b, 'second').length, 0);
    hp.receive({ ...event, hookPromptId: undefined });
    at.equal(hp.rowsFor(first.conversation.messages[1], 'first').length, 0);
    hp.receive({ ...event, hook: { ...event.hook, status: 'failed' } });
    hp.receive(event);
    at.deepEqual(hp.rowsFor(copy, 'first'), copy.hookRuns);
    at.equal(copy.hookRuns[0].status, 'failed');
    at.equal(b.hookRuns, undefined);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

async function reload() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'hook-history-'));
  var context = { globalStorageUri: { fsPath: root } };
  var chat = { id: 'restart', messages: [] };
  async function save(message) {
    var result = ds.applyConversationDeltaToRecord(chat, message.delta);
    chat = result.conversation;
    return { ok: true, conflicts: result.conflicts };
  }
  try {
    for (var turn of ['initial', 'continue']) {
      var journal = await oj.openTurnJournal(context, chat.id, cr.randomUUID());
      var state = { journal, promptId: 'user', hooks: new Map(), messages: new Map() };
      if (turn === 'initial') journal.record('prompt', { role: 'user', msgId: 'user', content: 'Run tests' });
      var hook = { executionId: turn, status: 'running', timestamp: new Date().toISOString() };
      hr.track(state, { hook });
      hr.track(state, { hook: { ...hook, executionId: turn + '-other', status: 'passed' } });
      at.equal(hr.track(state, { hook: { ...hook, executionId: turn + '-other' } }), undefined);
      await journal.close(false);
      var result = await rj.recoverTurnJournals(context, save, journal.file);
      at.equal(result.messages.length, turn === 'initial' ? 1 : 0);
    }
    at.equal(chat.messages.length, 1);
    at.equal(chat.messages[0].content, 'Run tests');
    var rows = chat.messages[0].hookRuns;
    at.equal(rows.length, 4);
    at.equal(rows[0].status, 'interrupted');
    at.equal(rows[1].status, 'passed');
    at.equal(rows[2].executionId, 'continue');
    at.equal(hr.merge(rows, [{ ...rows[0], status: 'cancelled' }])[0].status, 'cancelled');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function continueHistory() {
  var prior = { role: 'assistant', iteration: 1, msgId: 'old', content: 'Earlier response' };
  var next = { ...prior, msgId: 'new', content: 'Continued response' };
  function record(type, rows) {
    at.equal(type, 'history');
    at.deepEqual(rows, [next]);
  }
  var state = { id: 'chat', priorIds: new Set([prior.msgId]), journal: { record }, messages: new Map() };
  th.trackTurnHistory(state, { sessionId: state.id, messages: [prior, next] });
  at.deepEqual(Array.from(state.messages.values()), [next]);
}

function simultaneousWorkers() {
  var state = { promptId: 'prompt', hooks: new Map(), messages: new Map() };
  var record = {};
  function current() { return record; }
  function sendEvent(event) { hr.track(state, event); }
  function worker(id) {
    return er.createSubagentEventForwarder({ id, name: id }, 'parent', id + '-session', current, { sendEvent });
  }
  var one = worker('Atlas');
  var two = worker('Birch');
  function update(send, executionId, status) {
    send({ type: 'hook_status', hook: { executionId, name: 'Shared validation', status, timestamp: '2026-01-01T00:00:00Z' } });
  }
  update(one, 'a', 'running');
  update(two, 'b', 'queued');
  at.match(hp.summarize(Array.from(state.hooks.values())).text, /Atlas.*1 queued/);
  update(two, 'b', 'running');
  at.match(hp.summarize(Array.from(state.hooks.values())).text, /2 hooks running/);
  update(two, 'b', 'passed');
  var early = hr.patch(state);
  record.detached = true;
  update(one, 'a', 'cancelled');
  update(one, 'a', 'passed');
  var rows = hr.merge(early.hookRuns, hr.patch(state).hookRuns);
  at.equal(rows.length, 2);
  at.equal(rows[0].agentName, 'Atlas');
  at.equal(rows[0].sessionId, 'Atlas-session');
  at.equal(rows[1].subagentId, 'Birch');
  at.equal(hp.summarize(rows).status, 'cancelled');
  at.match(hp.summarize(rows).text, /1 cancelled.*Atlas/);
  var sameName = [{ ...rows[0], agentName: 'Reviewer' }, { ...rows[1], agentName: 'Reviewer' }];
  at.match(hp.summarize(sameName).text, /Reviewer \(Atlas\)/);
  var failed = { ...rows[0], status: 'failed' };
  at.equal(hp.summarize([failed, rows[1]]).status, 'failed');
  at.equal(hp.summarize([failed, { ...rows[1], retryOf: 'a' }]).status, 'passed');
}

ts.test('Concurrent workers retain identity, start order and detached cancellations in a shared dropdown', simultaneousWorkers);
ts.test('Continue validates only the current response when iterations restart', continueHistory);
ts.test('Hook updates follow their original prompt across remounts and chat switches', switchChats);
ts.test('Disk journal restores interrupted hooks on initial and continued turns without replaying commands', reload);
