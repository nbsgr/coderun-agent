import * as bw from '../../src/extension/context/compaction/engine/buildWireMessages.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ctl from '../../src/UI/controller/chats/chatHostController.js';
import * as status from '../../src/UI/manager/chats/compactionStatus.js';
import * as service from '../../src/extension/manager/chats/chatCompactionService.js';
import * as guard from '../../src/extension/manager/agent/contextBudgetGuard.js';
import * as cp from '../../src/extension/repository/chats/compactionCheckpointStore.js';

function fakeChat(id) {
  var notice = { hidden: true };
  var label = {};
  function setAttribute(key, value) {
    button[key] = value;
  }
  function querySelector(key) {
    if (key === '.cr-compacting') return notice;
    if (key === '#cr-compact-btn') return button;
    if (key === '.cr-compact-label') return label;
    return null;
  }
  var button = { setAttribute, querySelector };
  return { convId: id, container: { querySelector }, notice, label, button };
}

async function manual() {
  var saved = globalThis.window;
  var chat = fakeChat('manual-test');
  var events = [];
  function postMessage(message) {
    events.push(message);
    ctl.onHostChatMessage(message);
    if (message.type === 'compactError') at.equal(chat.button.disabled, true);
    return Promise.resolve(true);
  }
  globalThis.window = { _activeChatCtx: chat };
  try {
    await service.compactConversation({ conversationId: chat.convId, messages: [], operationId: 'test' }, { postMessage });
    at.equal(events[0].active, true);
    at.equal(events[1].type, 'compactError');
    at.equal(events[2].active, false);
    at.equal(chat.notice.hidden, true);
    at.equal(chat.button.disabled, false);
  } finally {
    globalThis.window = saved;
  }
}

function overlapping() {
  var first = fakeChat('one');
  var second = fakeChat('two');
  var event = { operationId: 'click', active: true, conversationId: 'one' };
  status.update(event, first);
  status.update(event, first);
  at.equal(first.label.textContent, 'Compacting conversation');
  at.equal(first.button['aria-busy'], 'true');
  status.update({ ...event, operationId: 'auto' }, second);
  at.equal(second.notice.hidden, true);
  var replacement = fakeChat('one');
  status.render(replacement);
  status.update({ ...event, active: false }, replacement);
  at.equal(replacement.notice.hidden, false);
  status.update({ ...event, operationId: 'auto', active: false }, replacement);
  at.equal(replacement.notice.hidden, true);
  at.equal(replacement.button.disabled, false);
}

async function automatic() {
  var events = [];
  var release;
  function waitForWrite(resolve) {
    release = resolve;
  }
  var pending = new Promise(waitForWrite);
  function get() {
    return {};
  }
  function update() {
    return pending;
  }
  function record(event) {
    if (event.type === 'compactionProgress') events.push(event.active);
  }
  var history = [];
  for (var i = 0; i < 40; i++) {
    history.push({ seq: i * 2 + 1, role: 'user', content: 'Explain this project' });
    history.push({ seq: i * 2 + 2, role: 'assistant', content: 'A'.repeat(3000) });
  }
  var session = { config: { model: 'fixture', provider: 'openai', contextLength: 8192 },
    immutableUiMessages: history, compactionEvent: record, extensionContext: { globalState: { get, update } } };
  var wire = [{ role: 'system', content: 'Instructions' }].concat(history);
  guard.projectV2WireInLoop(wire, [], 8192, session, 'auto-test');
  at.deepEqual(events, [true]);
  at.equal(history.length, 80);
  release();
  await cp.saveCompactionCheckpoint(session.extensionContext, 'barrier', null);
  at.deepEqual(events, [true, false]);
  session.immutableUiMessages = history.slice(0, 1);
  session.v2CompactionRecord = null;
  guard.projectV2WireInLoop(wire, [], 8192, session, 'auto-test');
  at.deepEqual(events, [true, false]);
}

function background() {
  var original = globalThis.window;
  var conversation = { id: 'parent', usage: { total_tokens: 23 } };
  var writes = 0;
  function getDashboardConversations() {
    return [conversation];
  }
  function updateConversationUsage(id) {
    at.equal(id, conversation.id);
    writes++;
  }
  globalThis.window = { getDashboardConversations, updateConversationUsage };
  try {
    var event = { type: 'usage', agentType: 'subagent', rootSessionId: conversation.id,
      runId: 'run1', subagentSessionId: 'child', totalUsage: { total_tokens: 42, requests: 2 }, requestComplete: true };
    ctl.onHostChatMessage({ type: 'agentEvent', event });
    at.equal(writes, 1);
    at.equal(conversation.usage.total_tokens, 23);
    at.equal(conversation.usage.childReports[JSON.stringify(['run1', 'child'])].total, 42);
  } finally {
    globalThis.window = original;
  }
}

ts.test('Manual progress clears on a no-op without a checkpoint', manual);
ts.test('Overlapping requests stay scoped across chat switches and remounts', overlapping);
ts.test('Automatic progress remains active through checkpoint persistence', automatic);
ts.test('Background usage reaches the parent after the stream closes', background);

function largeWindow() {
  var history = [];
  for (var i = 0; i < 12; i++) {
    history.push({ seq: i * 2 + 1, role: 'user', content: 'Review module ' + i });
    history.push({ seq: i * 2 + 2, role: 'assistant', content: 'Detailed module report '.repeat(180) });
  }
  var original = JSON.stringify(history);
  var budget = { window: 1000000, effectiveInputLimit: 950000, triggerTokens: 800000, targetTokens: 600000 };
  var fixed = { fixedTaxTokens: 15365, systemPromptText: 'System' };
  var normal = bw.buildWireMessages(history, null, budget, fixed, null, {});
  at.equal(normal.status, 'below_trigger');
  var manual = bw.buildWireMessages(history, null, { ...budget, triggerTokens: 1 }, { ...fixed, manual: true }, null, {});
  at.ok(manual.metrics.afterTokens < normal.metrics.afterTokens);
  var replay = bw.buildWireMessages(history, manual.nextRecord, budget, fixed, null, {});
  at.equal(replay.metrics.afterTokens, manual.metrics.afterTokens);
  at.equal(replay.wire.at(-1).content, history.at(-1).content);
  at.equal(JSON.stringify(history), original);
}

ts.test('Compact chat reduces eligible history far below the automatic threshold and replays it', largeWindow);
