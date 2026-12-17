// ==========================================
// CHECK CANONICAL TOOL CONTENT AND SYNTHETIC CHILD IDENTITIES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as cd from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as ci from '../../src/extension/agents/subagents/childResponseId.js';
import * as rc from '../../src/extension/manager/chats/recovery/restoreChildResult.js';
import * as rs from '../../src/extension/manager/subagents/restoreChildSession.js';

function checkContent() {
  for (var rawResult of [undefined, { content: 'full' }]) {
    var tool = { role: 'tool', msgId: 'm', seq: 1, tool_name: 'read_file', tool_call_id: 'call',
      content: 'full', result: { status: 'completed' }, rawResult };
    var record = { id: 'fixture', revision: 3, messages: [tool] };
    var update = cd.applyConversationDeltaToRecord(record, { baseRevision: 3, upsertMessages: [{ ...tool, content: 'changed' }] });
    at.equal(update.conflicts[0].reason, 'protected_tool_content');
    at.equal(update.conversation.messages[0].content, 'full');
  }
}

function checkIdentity() {
  var children = new Map();
  for (var sessionId of ['old', 'new']) {
    var data = { sessionId, status: 'completed', loopResult: { content: sessionId } };
    children.set(sessionId, { events: [{ type: 'child_result', data }] });
  }
  var history = [{ result: { subagents: [{ id: 'worker', sessionId: 'old' }] } }];
  var call = { id: ci.childResponseId('new'), function: { arguments: { id: 'worker' } } };
  at.equal(rc.restoreChildResult(call, history, children).content, 'new');
  call.function.arguments.subagentSessionId = 'old';
  at.equal(rc.restoreChildResult(call, history, children), null);
}

function checkPrefixes() {
  var chunk = { content: 'full answer', thinking: 'reasoning' };
  var trace = { finalResponse: { text: 'full', thinking: 'rea' } };
  var child = rs.restoreChildSession('parent', 'child', [{ type: 'chunk', data: { chunk } }], null, trace);
  at.equal(child.result.content, chunk.content);
  at.equal(child.trace.finalResponse.thinking, chunk.thinking);
  at.equal(child.status, 'interrupted');
}
ts.test('protect completed tool content with or without a raw result', checkContent);
ts.test('use response digest before legacy worker listings', checkIdentity);
ts.test('recover complete streamed evidence from partial snapshots', checkPrefixes);
