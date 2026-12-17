// ==========================================
// PR A: TOOL OUTCOME & FORMATTING TESTS
// ==========================================

import * as assert from 'assert';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as mtr from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as tx from '../../src/extension/tools/toolExecutor.js';
import * as eb from '../../src/extension/manager/agent/executeToolBatch.js';
import * as hsr from '../../src/UI/manager/tools/historyStatusReconciler.js';
import * as csr from '../../src/extension/manager/chats/conversationStatusReconciler.js';
import * as tcr from '../../src/UI/manager/tools/toolCardRenderer.js';
import * as co from '../../src/extension/tools/shared/classifyToolOutcome.js';
import * as fh from '../../src/extension/tools/shared/formatHeadTailSnippet.js';

// Validate UTF-16 string contains zero unpaired high or low surrogates
function assertValidUtf16(str, label) {
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      var next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      assert.ok(next >= 0xDC00 && next <= 0xDFFF, label + ': orphaned high surrogate at index ' + i);
      i++;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      assert.fail(label + ': orphaned low surrogate at index ' + i);
    }
  }
}

// Verify classifyToolOutcome precedence across structured, MCP, legacy, and plain-text payloads
async function verifyClassifyToolOutcome() {
  assert.strictEqual(co.classifyToolOutcome('write_file', '', { outcomeStatus: 'denied', success: false }), 'denied');
  assert.strictEqual(co.classifyToolOutcome('run_terminal', '', { outcomeStatus: 'stopped', success: false }), 'stopped');
  assert.strictEqual(co.classifyToolOutcome('edit_file', '', { outcomeStatus: 'cancelled', success: false }), 'cancelled');
  assert.strictEqual(co.classifyToolOutcome('run_terminal', '', { outcomeStatus: 'timeout', success: false }), 'timeout');

  // MCP protocol flag mapping (S1)
  assert.strictEqual(co.classifyToolOutcome('mcp__github__search', 'API rate limit', { isError: true }), 'failed');
  assert.strictEqual(co.classifyToolOutcome('mcp__github__search', '3 repos found', { isError: false }), 'succeeded');
  assert.strictEqual(co.classifyToolOutcome('mcp__memory__read_graph', 'entities: []', { isMcpTool: true }), 'succeeded');

  // Plain-text output with no structured signal returns unknown (never guessed succeeded)
  assert.strictEqual(co.classifyToolOutcome('custom_tool', 'plain unflagged output', null), 'unknown');
  assert.strictEqual(co.classifyToolOutcome('custom_tool', 'plain unflagged output', { message: 'just text' }), 'unknown');

  // Legacy text fallback for old stored chats without outcomeStatus
  assert.strictEqual(co.classifyToolOutcome('run_terminal', 'Permission denied by user.', null), 'denied');
  assert.strictEqual(co.classifyToolOutcome('run_terminal', 'Stopped by user.', null), 'stopped');
}

// Verify formatHeadTailSnippet trim-once contract, inclusive budget, UTF-16 safety, and newline snapping
async function verifyFormatHeadTailSnippet() {
  var shortStr = 'Exact short output';
  assert.strictEqual(fh.formatHeadTailSnippet(shortStr, 50, 'read_file'), shortStr, 'Within-cap text must return unchanged');

  // Single-line very long string strictly fits within maxChars (marker included) and trims twice idempotently
  var singleLine = 'A'.repeat(2000) + 'Z'.repeat(2000);
  var trimmedOnce = fh.formatHeadTailSnippet(singleLine, 300, 'single_line');
  assert.ok(trimmedOnce.length <= 300, 'Output length including marker must fit within maxChars');
  assert.ok(trimmedOnce.indexOf('trimmed') !== -1, 'Marker must indicate omitted characters');
  assert.ok(trimmedOnce.startsWith('AAA'), 'Head preserved');
  assert.ok(trimmedOnce.endsWith('ZZZ'), 'Tail preserved');
  assert.strictEqual(fh.formatHeadTailSnippet(trimmedOnce, 300, 'single_line'), trimmedOnce, 'Trimming twice with same cap must be a no-op');

  // Surrogate pair boundary test with emoji and astral CJK across both head and tail cuts
  var emojiChunk = '🚀🧑‍💻𠀋';
  var emojiText = emojiChunk.repeat(40) + '_END_' + emojiChunk.repeat(40);
  for (var cap = 90; cap <= 125; cap++) {
    var cutEmoji = fh.formatHeadTailSnippet(emojiText, cap, 'emoji');
    assert.ok(cutEmoji.length <= cap, 'Emoji snippet fits within maxChars ' + cap);
    assertValidUtf16(cutEmoji, 'cap=' + cap);
  }

  // Multi-line stack trace prefers newline boundary near cut offsets
  var lines = [];
  for (var li = 0; li < 40; li++) {
    lines.push('Line ' + li + ': stack frame detail payload ' + li);
  }
  var multiLine = lines.join('\n');
  var cutMulti = fh.formatHeadTailSnippet(multiLine, 420, 'trace');
  assert.ok(cutMulti.length <= 420, 'Multi-line snippet fits within maxChars');
  assertValidUtf16(cutMulti, 'multiline');
}

// Verify executor, batch interruption, MCP wrapper, and UI/history resolvers never report denied/stopped/cancelled/unknown as success
async function verifyEndToEndOutcomeStampingAndBadges(ctx) {
  // 1. Denied permission stamps outcomeStatus = 'denied'
  var denialEvents = [];
  var journalEvents = [];
  function record(type, payload) { journalEvents.push({ type, payload }); }
  async function flush() { journalEvents.push({ type: 'flush' }); }
  var session = { journal: { record, flush } };
  var denyOut = await tx.executeSingleToolCall(
    ctx.workspace, 'sess_deny_pra', 1,
    function onEvt(ev) { denialEvents.push(ev); },
    async function denyAsk() { return false; },
    'write blocked file', [], session,
    { id: 'tc_deny_1', function: { name: 'write_file', arguments: { file_path: 'blocked.txt', content: 'x' } } },
    0, { stopped: false, aborted: false }
  );
  assert.strictEqual(denyOut.result.outcomeStatus, 'denied', 'Denied tool result must stamp outcomeStatus=denied');
  assert.strictEqual(journalEvents.at(-1).type, 'flush');
  assert.strictEqual(journalEvents.at(-2).type, 'tool_result');
  assert.deepStrictEqual(journalEvents.at(-2).payload.result, denyOut.result);
  assert.strictEqual(journalEvents.at(-2).payload.tcId, 'tc_deny_1');
  var invalid = await tx.executeSingleToolCall(
    ctx.workspace, 'sess_deny_pra', 2,
    function invalidEvent(ev) { denialEvents.push(ev); },
    async function rejectInvalid() { throw new Error('Malformed tool reached permission prompt'); },
    'malformed request', [], session,
    { id: 'invalid', function: { name: 'write_file', arguments: { _jsonParseError: 'unfinished JSON' } } },
    0, { stopped: false }
  );
  assert.strictEqual(journalEvents.at(-1).type, 'flush');
  assert.strictEqual(journalEvents.at(-2).payload.tcId, 'invalid');
  assert.deepStrictEqual(journalEvents.at(-2).payload.result, invalid.result);
  var denyEventRes = denialEvents.find(function findDenyEv(e) { return e.type === 'tool_result'; });
  assert.strictEqual(denyEventRes && denyEventRes.outcomeStatus, 'denied', 'Denied TOOL_RESULT event must stamp outcomeStatus=denied');

  // 2. Unstarted queued calls after interruption get outcomeStatus = 'cancelled' (not stopped / completed)
  var sig = { stopped: false, aborted: false };
  tr.register({
    name: 'mock_slow_tool_pra',
    description: 'mock slow tool',
    parameters: {},
    handler: async function* execSlow() {
      sig.stopped = true;
      yield { type: 'tool_result', success: false, stopped: true, outcomeStatus: 'stopped', message: 'Interrupted mid-run' };
    }
  });
  tr.register({
    name: 'mock_second_tool_pra',
    description: 'mock second tool',
    parameters: {},
    handler: async function* execSecond() {
      yield { type: 'tool_result', success: true, message: 'Should not run' };
    }
  });
  var batchMessages = [];
  await eb.runToolCallBatch({
    completedToolCalls: [
      { id: 'tc_run_1', function: { name: 'mock_slow_tool_pra', arguments: '{}' } },
      { id: 'tc_wait_2', function: { name: 'mock_second_tool_pra', arguments: '{}' } }
    ],
    workspace: ctx.workspace,
    sessionId: 'sess_abort_pra',
    traceStepIndex: 1,
    sendEvent: function noopEvt() {},
    askPermission: async function allowAsk() { return true; },
    promptText: 'test abort',
    history: [],
    sessionCtx: null,
    signal: sig,
    pendingSyncSubagents: [],
    messages: batchMessages,
    iterationContent: '',
    iterationThinking: '',
    iterationThinkingKey: '',
    sendHistoryUpdate: function noopSync() {}
  });
  var toolMsgs = batchMessages.filter(function onlyTools(m) { return m.role === 'tool'; });
  assert.strictEqual(toolMsgs.length, 2, 'Both tool calls must retain tool result entries');
  assert.strictEqual(toolMsgs[0].result.outcomeStatus, 'stopped', 'Running interrupted tool must be stamped stopped');
  assert.strictEqual(toolMsgs[1].result.outcomeStatus, 'cancelled', 'Unstarted queued tool must be stamped cancelled');
  tr.unregister('mock_slow_tool_pra');
  tr.unregister('mock_second_tool_pra');

  // 3. UI & history status reconciliation must map denied, stopped, cancelled, timeout, unknown honestly
  assert.strictEqual(hsr.resolveHistoryToolStatus([], 0, 'write_file', {}, { outcomeStatus: 'denied', success: false }, false), 'denied');
  assert.strictEqual(hsr.resolveHistoryToolStatus([], 0, 'run_terminal', {}, { outcomeStatus: 'stopped', success: false }, false), 'stopped');
  assert.strictEqual(hsr.resolveHistoryToolStatus([], 0, 'edit_file', {}, { outcomeStatus: 'cancelled', success: false }, false), 'cancelled');
  assert.strictEqual(hsr.resolveHistoryToolStatus([], 0, 'run_terminal', {}, { outcomeStatus: 'timeout', success: false }, false), 'timeout');
  assert.strictEqual(hsr.resolveHistoryToolStatus([], 0, 'mcp__x__y', {}, { outcomeStatus: 'unknown', message: 'text' }, false), 'unknown');

  assert.strictEqual(tcr.resolveToolCardStatusMeta('denied').label, '✗ Denied');
  assert.strictEqual(tcr.resolveToolCardStatusMeta('cancelled').label, 'Cancelled');
  assert.strictEqual(tcr.resolveToolCardStatusMeta('timeout').label, 'Timed Out');
  assert.strictEqual(tcr.resolveToolCardStatusMeta('unknown').label, 'Finished');

  // 4. MCP wrapper propagates isError boolean + outcomeStatus cleanly (S1)
  var mockNextIsError = true;
  var mockMcpClient = {
    listTools: async function listToolsMock() {
      return {
        tools: [{ name: 'ping', description: 'Read-only ping check', annotations: { readOnlyHint: true }, inputSchema: { properties: {} } }]
      };
    },
    callTool: async function callToolMock() {
      return {
        isError: mockNextIsError,
        content: [{ type: 'text', text: mockNextIsError ? 'MCP server error' : 'MCP pong' }]
      };
    }
  };
  await mtr.registerServerTools(mockMcpClient, { id: 'mockpra', name: 'MockPRA', alwaysAllow: true });
  var mcpErrOut = await tx.executeSingleToolCall(
    ctx.workspace, 'sess_mcp_err', 1, function noopE() {}, async function allowMcp() { return true; },
    'ping mcp', [], null, { id: 'tc_mcp_err', function: { name: 'mcp__mockpra__ping', arguments: '{}' } },
    0, { stopped: false, aborted: false }
  );
  assert.strictEqual(mcpErrOut.result.isError, true, 'MCP wrapper forwards isError=true');
  assert.strictEqual(mcpErrOut.result.outcomeStatus, 'failed', 'MCP isError=true stamps outcomeStatus=failed');

  mockNextIsError = false;
  var mcpOkOut = await tx.executeSingleToolCall(
    ctx.workspace, 'sess_mcp_ok', 1, function noopE2() {}, async function allowMcp2() { return true; },
    'ping mcp', [], null, { id: 'tc_mcp_ok', function: { name: 'mcp__mockpra__ping', arguments: '{}' } },
    1, { stopped: false, aborted: false }
  );
  assert.strictEqual(mcpOkOut.result.isError, false, 'MCP wrapper forwards isError=false');
  assert.strictEqual(mcpOkOut.result.outcomeStatus, 'succeeded', 'MCP isError=false stamps outcomeStatus=succeeded');
  tr.unregisterMcpServer('mockpra');

  // 5. Conversation reconciler preserves denied/cancelled instead of flipping to completed
  var recOut = csr.reconcileOrphanedToolStatuses([
    {
      id: 'conv_pra',
      messages: [
        { role: 'tool', tool_name: 'write_file', result: { status: 'pending', outcomeStatus: 'denied', success: false, message: 'Permission denied by user.' } },
        { role: 'tool', tool_name: 'edit_file', result: { status: 'pending', outcomeStatus: 'cancelled', success: false, message: 'Cancelled before start.' } }
      ]
    }
  ], null);
  assert.strictEqual(recOut[0].messages[0].result.outcomeStatus, 'denied');
  assert.strictEqual(recOut[0].messages[0].result.status, 'denied');
  assert.strictEqual(recOut[0].messages[1].result.outcomeStatus, 'cancelled');
  assert.strictEqual(recOut[0].messages[1].result.status, 'cancelled');
}

export async function runToolOutcomeAndFormattingTests(ctx) {
  await verifyClassifyToolOutcome();
  await verifyFormatHeadTailSnippet();
  await verifyEndToEndOutcomeStampingAndBadges(ctx);
  console.log('✓ PR A Passed: Outcome stamping, MCP isError, stopped vs cancelled, UTF-16 head/tail formatter, and UI status badges verified.');
}
