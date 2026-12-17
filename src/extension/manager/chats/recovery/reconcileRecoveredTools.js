// ==========================================
// RECONCILE INTERRUPTED TOOL EXECUTIONS
// ==========================================
import * as rs from './restoreStreamedCalls.js';
import * as vt from '../commit/verifyTurn.js';

// Restore missing placeholders by execution ID without inventing successful results.
export function reconcileRecoveredTools(state) {
  var tools = new Map();
  var calls = new Set();
  var owner;
  for (var partial of state.partial.values()) {
    rs.restoreStreamedCalls(state, partial);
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
  for (var [id, data] of state.manifest.results) {
    var pending = tools.get(id);
    if (!pending) throw new Error('Missing parent tool call for ' + id);
    pending.rawResult = data.result;
    pending.executionArguments = data.args;
    if (!pending.result || pending.result.status === 'pending') {
      pending.result = data.result;
      pending.content = data.result?.content ?? data.result?.output ?? JSON.stringify(data.result);
      pending.tool_name = data.toolName;
    }
  }
  for (var entry of tools.values()) {
    if (entry.result?.status === 'pending') {
      entry.result.status = 'interrupted';
      entry.content = 'Execution interrupted';
    }
  }
  var target = owner || state.messages.values().next().value;
  if (target && state.manifest) vt.attachTurnDetails(target, state.manifest);
}
