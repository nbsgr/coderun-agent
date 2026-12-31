import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as gs from '../../src/UI/manager/tools/toolGroupStatus.js';
import * as requests from '../../src/UI/manager/tools/toolDetailRequests.js';
import * as tp from '../../src/extension/manager/chats/toolProjection.js';
import * as store from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as chats from '../../src/extension/manager/chats/conversationsService.js';
import * as delivery from '../../src/extension/manager/terminal/terminalDelivery.js';
import * as sw from '../../src/UI/manager/chats/slidingWindowController.js';

function boundaries() {
  for (var type of ['action', 'terminal_output', 'agent_iteration', 'tool_result', 'usage', 'subagent_status']) {
    at.equal(gs.isBoundary({ type, content: 'progress' }), false);
  }
  for (var key of ['content', 'thinking']) {
    at.equal(gs.isBoundary({ type: key, content: '  \n' }), false);
    at.equal(gs.isBoundary({ type: key, content: 'yes' }), true);
    at.equal(gs.isBoundary({ message: { [key]: 'yes' } }), true);
  }
  var mixed = [{ status: 'completed' }, { status: 'running' }, { status: 'failed' }];
  at.equal(gs.aggregate(mixed).label, 'Running · 1 Failed');
  mixed[1].status = 'timeout';
  at.equal(gs.aggregate(mixed).label, '2 Failed');
}

function fixture() {
  var messages = [{ role: 'user', seq: 1, msgId: 'prompt', content: 'inspect' }];
  for (var i = 0; i < 75; i++) {
    var id = 'call-' + i;
    var args = { file_path: 'fixture', content: 'private-input'.repeat(6000) };
    var result = { content: 'private-output'.repeat(6000), success: true, actionLog: ['done'], diffSnapshot: { patch: 'private-diff' } };
    messages.push({ role: 'assistant', msgId: 'a' + i, seq: i * 2 + 2, content: '',
      tool_calls: [{ id, function: { name: 'edit_file', arguments: JSON.stringify(args) } }] });
    messages.push({ role: 'tool', tool_call_id: id, msgId: 't' + i, seq: i * 2 + 3,
      tool_name: 'edit_file', content: result.content, result });
  }
  return { id: 'group-test', messages };
}

function protectStorage() {
  var original = fixture();
  var projected = tp.conversation(original);
  at.doesNotMatch(JSON.stringify(projected), /private-/);
  at.equal(sw.partitionMessagesIntoWindowChunks(projected.messages, 18).length, 1);
  at.deepEqual(tp.restore(original, projected), original);
  projected.messages[1].msgId = 'changed';
  function stale() { tp.restore(original, projected); }
  at.throws(stale, { code: 'STALE_SNAPSHOT' });
}

async function disk() {
  var root = await fs.mkdtemp(path.join(os.tmpdir(), 'cr-tool-detail-'));
  try {
    var dir = path.join(root, 'chats');
    await fs.mkdir(dir);
    var original = fixture();
    await store.writeFullJsonlConversation(dir, original);
    var windowed = await store.readJsonlWindow(dir, original.id, { tailSteps: 18, allowStepSlice: true });
    var rows = tp.conversation(windowed.conversation).messages;
    at.equal(rows.length, 151);
    var ref = requests.reference(rows[1], 0, rows[2]);
    var response;
    function get() { return { mode: 'file_offloaded' }; }
    function postMessage(message) { response = message; return true; }
    var context = { globalStorageUri: { fsPath: root }, globalState: { get } };
    var stored = await store.readFullJsonlConversation(dir, original.id);
    var projected = tp.conversation(stored);
    var saved = await chats.saveConversations({ partialConversations: [projected] }, context);
    at.equal(saved.ok, true, saved.error);
    var after = await store.readFullJsonlConversation(dir, original.id);
    at.deepEqual(after.messages[1].tool_calls, stored.messages[1].tool_calls);
    at.deepEqual(after.messages[2].result, stored.messages[2].result);
    at.equal(after.messages[2].toolProjection, undefined);
    var query = { ...ref, requestId: 'one', conversationId: original.id };
    await chats.loadToolDetails(query, { postMessage }, context);
    at.equal(response.error, undefined);
    at.equal(response.args, original.messages[1].tool_calls[0].function.arguments);
    at.equal(response.result.content, original.messages[2].result.content);
    at.deepEqual(response.result.diffSnapshot, original.messages[2].result.diffSnapshot);
    query.tool.callId = 'wrong';
    await chats.loadToolDetails(query, { postMessage }, context);
    at.ok(response.error);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function cancelRequest() {
  var before = globalThis.window;
  var outbound;
  function postMessage(request) { outbound = request; }
  globalThis.window = { VSCODE_API: { postMessage } };
  try {
    var entry = { group: { ctx: { convId: 'first' } }, ref: {} };
    var task = requests.request(entry);
    requests.receive({ ...outbound, conversationId: 'second', result: 'wrong' });
    requests.cancel(entry);
    requests.receive({ ...outbound, result: 'late' });
    at.equal(await task, null);
  } finally {
    globalThis.window = before;
  }
}

function terminalDelivery() {
  var view = {};
  var received = [];
  function send(event) { received.push(event.chunk || event.type); }
  function emit(type, chunk) {
    delivery.deliver(view, { type, chunk, terminalId: 'term', sessionId: 'chat', runId: 'run' }, send);
  }
  var message = { conversationId: 'chat', terminalId: 'term', runId: 'run', expanded: false };
  emit('terminal_start');
  delivery.setDelivery(view, message);
  emit('terminal_output', 'first');
  emit('terminal_output', 'second');
  delivery.setDelivery(view, { ...message, runId: 'other', expanded: true });
  at.deepEqual(received, ['terminal_start']);
  delivery.setDelivery(view, { ...message, expanded: true });
  emit('terminal_output', 'third');
  delivery.setDelivery(view, message);
  emit('terminal_output', 'last');
  emit('terminal_exit');
  at.deepEqual(received, ['terminal_start', 'firstsecond', 'third', 'last', 'terminal_exit']);
}

ts.test('terminal delivery flushes collapsed output in order on expansion and exit', terminalDelivery);
ts.test('tool groups split only for actual text and aggregate mixed outcomes', boundaries);
ts.test('projected groups preserve originals and reject stale identities', protectStorage);
ts.test('75 consecutive calls stay together and restore original JSONL fields on demand', disk);
ts.test('collapsed and unrelated tool detail replies cannot hydrate another card', cancelRequest);
