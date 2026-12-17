// ==========================================
// VERIFY INTERRUPTED AND REUSED CHILD EXECUTIONS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as rc from '../../src/extension/manager/chats/recovery/restoreChildResult.js';
import * as rs from '../../src/extension/manager/subagents/restoreChildSession.js';
import * as fr from '../../src/extension/manager/subagents/childFilesRead.js';
import * as vm from '../../src/extension/manager/chats/merge/validateMessageMutation.js';
import * as hl from '../../src/UI/manager/chats/chatHistoryLoader.js';

function checkRecovery() {
  var call = { id: 'call', function: { arguments: { id: 'worker', subagentSessionId: 'new' } } };
  var history = [{ result: { subagents: [{ id: 'worker', sessionId: 'old' }] } }];
  var end = { type: 'child_result', data: { sessionId: 'new', status: 'completed', result: { content: 'answer', thinking: 'thinking' } } };
  var children = new Map([['old', { events: [{ ...end, data: { ...end.data, sessionId: 'old' } }] }]]);
  at.equal(rc.restoreChildResult(call, history, children), null);
  children.set('new', { events: [end] });
  at.equal(rc.restoreChildResult(call, history, children).result.sessionId, 'new');
  var child = rs.restoreChildSession('parent', 'new', [end]);
  at.equal(child.result.content, 'answer');
  at.equal(child.result.thinking, 'thinking');
  var partial = rs.restoreChildSession('parent', 'new', [{ type: 'chunk', data: { chunk: { content: 'partial' } } }]);
  at.equal(partial.result.content, 'partial');
  at.equal(partial.result.success, false);
  var read = { toolName: 'read_file', input: { file_path: 'sample' }, success: true };
  at.deepEqual(fr.childFilesRead({ trace: { steps: [{ toolCalls: [read, read] }] } }), ['sample']);
}

function checkProtection() {
  for (var key of ['attachments', 'images', 'permissions', 'childTurns']) {
    at.ok(vm.validateMessageMutation({ [key]: ['item'] }, { [key]: [] }));
  }
  var tool = { role: 'tool', tool_call_id: 'other', result: { status: 'completed', entries: ['one'] } };
  at.ok(vm.validateMessageMutation(tool, { result: { entries: [] } }));
  at.ok(vm.validateMessageMutation(tool, { result: { status: null } }));
  at.equal(hl.findMatchingToolResponse([{}, tool], 'missing', 0, 0), null);
}
ts.test('replay child answers only for the matching execution', checkRecovery);
ts.test('reject empty evidence and positional mismatches', checkProtection);
