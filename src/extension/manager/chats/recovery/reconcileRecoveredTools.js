// ==========================================
// RECONCILE INTERRUPTED TOOL EXECUTIONS
// ==========================================
import * as cr from '../commit/checkResponse.js';
import * as rc from './restoreChildResult.js';
import * as op from './orderToolPairs.js';
import * as rs from './restoreStreamedCalls.js';
import * as vt from '../commit/verifyTurn.js';

// Restore missing placeholders by execution ID without inventing successful results.
export function reconcileRecoveredTools(state) {
  var tools = new Map();
  var calls = new Set();
  var owner;
  for (var partial of state.partial.values()) {
    cr.checkResponse(partial, state.manifest.responses?.get(partial.iteration), true);
    rs.restoreStreamedCalls(state, partial);
    if (!partial.content && !partial.thinking && !partial.signatures && !partial.tool_calls?.length) state.messages.delete(partial.msgId);
    if (partial.content || partial.thinking || partial.signatures || partial.tool_calls?.length) state.messages.set(partial.msgId, partial);
  }
  for (var row of state.messages.values()) {
    delete row.seq;
    if (row.role === 'tool') tools.set(row.tool_call_id, row);
    if (row.role === 'assistant') owner = row;
    for (var call of row.tool_calls || []) calls.add(call.id);
  }
  for (var batch of state.batches) {
    for (var item of batch.calls) {
      if (!calls.has(item.id)) {
        var assistant = state.partial.get(batch.iteration) || {
          role: 'assistant', msgId: state.run + '-call-' + batch.calls[0].id,
          iteration: batch.iteration, content: '', status: 'interrupted'
        };
        owner = state.messages.get(assistant.msgId) || assistant;
        owner.tool_calls ||= [];
        owner.tool_calls.push(item);
        calls.add(item.id);
        state.messages.set(owner.msgId, owner);
      }
      if (!tools.has(item.id)) {
        var tool = { role: 'tool', msgId: state.run + '-tool-' + item.id,
          tool_call_id: item.id, tool_name: item.function?.name, result: { status: 'pending' } };
        tools.set(item.id, tool);
        state.messages.set(tool.msgId, tool);
      }
    }
  }
  // Synthetic responses are outside the provider's normalized tool batch.
  for (var parent of state.messages.values()) {
    for (var call of parent.tool_calls || []) {
      if (call.function?.name !== 'subagent_response' || tools.has(call.id)) continue;
      var child = rc.restoreChildResult(call, state.messages.values(), state.manifest.children);
      // Do not report success if no unique child session survived the interruption.
      child ||= { role: 'tool', kind: 'tool', msgId: state.run + '-tool-' + call.id,
        tool_call_id: call.id, tool_name: 'subagent_response', result: { status: 'pending' } };
      tools.set(call.id, child);
      state.messages.set(child.msgId, child);
    }
  }
  for (var [id, data] of state.manifest.results) {
    var pending = tools.get(id);
    if (!pending) throw new Error('Missing parent tool call for ' + id);
    pending.rawResult = data.result;
    pending.executionArguments = data.args;
    // A legacy position match can have retained the ID but copied another tool's payload.
    if (!pending.result || pending.result.status === 'pending' || pending.tool_name !== data.toolName ||
        (pending.result.toolCallId && pending.result.toolCallId !== id)) {
      pending.result = data.result;
      pending.content = data.result?.content ?? data.result?.output ?? JSON.stringify(data.result);
      pending.tool_name = data.toolName;
    }
  }
  for (var entry of tools.values()) {
    if (entry.result?.status === 'pending') {
      entry.result = Object.assign({}, entry.result, { status: 'interrupted' });
      if (entry.tool_name?.startsWith('mcp__')) {
        entry.result.unknownOutcome = true;
        entry.content = 'External outcome unknown after interruption. Inspect external state before retrying.';
      } else entry.content = 'Execution interrupted';
    }
  }
  // Restore execution order before the storage adapter assigns monotonically increasing sequences.
  var ordered = op.orderToolPairs(Array.from(state.messages.values()));
  state.messages.clear();
  for (var message of ordered) state.messages.set(message.msgId, message);
  var target = owner || state.messages.values().next().value;
  if (target && state.manifest) vt.attachTurnDetails(target, state.manifest);
}
