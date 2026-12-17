// ==========================================
// PARALLEL TOOL IDENTITY AND RESTART ORDER
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as uh from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as ot from '../../src/extension/repository/chats/journal/observeTurn.js';
import * as rt from '../../src/extension/manager/chats/recovery/reconcileRecoveredTools.js';
import * as vp from '../../src/extension/manager/chats/commit/verifyToolPairs.js';
import * as vm from '../../src/extension/manager/chats/merge/validateMessageMutation.js';
import * as cv from '../../src/UI/manager/dashboard/conversationStore.js';

// Reproduce a six-call batch whose source indices overlap the previous turn.
function checkParallelTools() {
  var context = {};
  var previous = { role: 'tool', tool_call_id: 'old', tool_name: 'read_file', content: 'preserve' };
  uh.seedImmutableUiHistory(context, [{ role: 'user', content: 'first' }, previous, { role: 'user', content: 'again' }]);
  var calls = [];
  var batch = [{ role: 'assistant', iteration: 1, tool_calls: calls }];
  for (var name of ['listBrowserPages', 'list_directory', 'sandbox', 'sandbox', 'search_files', 'run_terminal']) {
    var id = 'call_' + batch.length;
    calls.push({ id, function: { name, arguments: '{}' } });
    batch.push({ role: 'tool', tool_name: name, tool_call_id: id, result: { status: 'pending' } });
  }
  uh.syncImmutableUiHistory(context, batch, batch);
  for (var index = 6; index > 0; index--) {
    batch[index].result = { status: 'completed', toolCallId: calls[index - 1].id, output: 'result ' + index };
    uh.syncImmutableUiHistory(context, batch, batch);
  }
  var mirror = context.immutableUiMessages;
  at.equal(mirror.length, 10);
  at.equal(mirror[1].content, 'preserve');
  for (var offset = 1; offset <= 6; offset++) {
    at.equal(mirror[3 + offset].tool_call_id, calls[offset - 1].id);
    at.deepEqual(mirror[3 + offset].result, batch[offset].result);
  }
  at.equal(vm.validateMessageMutation(mirror[4], batch[2]), 'conflicting_tool_call_id');
}

// An interrupted older build retained the first ID but overwrote its result with the second one.
function checkRecoveredOrder() {
  var manifest = ot.createManifest('chat');
  var calls = [
    { id: 'browser', function: { name: 'listBrowserPages', arguments: '{}' } },
    { id: 'files', function: { name: 'list_directory', arguments: '{}' } }
  ];
  var batch = { iteration: 1, calls };
  ot.observeTurn(manifest, 'tool_calls', batch);
  for (var call of calls) {
    ot.observeTurn(manifest, 'tool_result', { tcId: call.id, toolName: call.function.name,
      args: {}, result: { toolCallId: call.id, output: call.id } });
  }
  var parent = { role: 'assistant', msgId: 'a', tool_calls: calls };
  var wrong = { role: 'tool', msgId: 'b', tool_call_id: 'browser', tool_name: 'list_directory', result: { toolCallId: 'files' } };
  var answer = { role: 'assistant', msgId: 'c', thinking: 'why', content: 'answer' };
  var state = { manifest, partial: new Map(), batches: [batch], run: 'run',
    messages: new Map([['a', parent], ['b', wrong], ['c', answer]]) };
  rt.reconcileRecoveredTools(state);
  rt.reconcileRecoveredTools(state);
  var rows = Array.from(state.messages.values());
  at.equal(rows.length, 4);
  at.equal(rows[1].tool_name, 'listBrowserPages');
  at.equal(rows[1].content, 'browser');
  at.equal(rows[2].content, 'files');
  at.equal(rows[3], answer);
  vp.verifyToolPairs(rows, manifest);
  var chat = { id: 'chat', messages: [parent, answer] };
  for (var i = 0; i < rows.length; i++) rows[i].seq = i + 1;
  cv.applyHostTurnDeltaToStore('chat', { type: 'recoveredTurn', messages: rows }, chat);
  at.equal(chat.messages[2].tool_call_id, 'files');
  at.equal(chat.messages[3].thinking, 'why');
  rows[1].result = rows[2].result;
  function verifyMismatch() {
    vp.verifyToolPairs(rows, manifest);
  }
  at.throws(verifyMismatch, /Tool request mismatch/);
}

ts.test('parallel tools use execution IDs across shifted history windows', checkParallelTools);
ts.test('recovery restores IDs and result order before final answer in storage and UI', checkRecoveredOrder);
