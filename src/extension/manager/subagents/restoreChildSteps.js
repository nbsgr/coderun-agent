// ==========================================
// REPLAY CHILD PROVIDER AND TOOL EVENTS
// ==========================================
import * as se from '../agent/resolveStreamEvidence.js';
import * as ms from './mergeChildSignatures.js';
import * as ac from '../agent/accumulateChunkToolCalls.js';
import * as rt from './restoreChildTool.js';

// Rebuild in provider order while retaining trace timings, checkpoints and usage.
export function restoreChildSteps(trace, events) {
  var steps = new Map();
  var batches = new Map();
  var calls = new Map();
  var chunks = new Map();
  var completed = new Map();
  var iteration = 1;
  for (var saved of trace.steps || []) steps.set(saved.stepIndex || steps.size + 1, saved);
  for (var event of events) {
    var data = event.data;
    if (event.type === 'child_iteration') {
      completed.set(data.iteration, data);
    }
    if (!['chunk', 'child_iteration', 'tool_calls', 'tool_result'].includes(event.type)) continue;
    iteration = data.iteration || calls.get(data.tcId) || iteration;
    var step = steps.get(iteration) || { stepIndex: iteration, llmCall: {}, toolCalls: [] };
    step.toolCalls ||= step.tools || [];
    steps.set(iteration, step);
    if (event.type === 'chunk' || event.type === 'child_iteration') {
      var chunk = data.chunk || {};
      var parts = chunks.get(iteration) || { deltas: [], tools: [], signatures: {} };
      if (data.chunk) parts.deltas.push(chunk);
      if (data.thinkingKey) parts.thinkingKey = data.thinkingKey;
      if (chunk.thinkingKey) parts.thinkingKey = chunk.thinkingKey;
      if (chunk.signature) {
        var block = chunk.blockIndex || 0;
        parts.signatures[block] = (parts.signatures[block] || '') + chunk.signature;
      }
      if (chunk.tool_calls?.length) ac.accumulateChunkToolCalls(chunk.tool_calls, parts.tools);
      chunks.set(iteration, parts);
    }
    if (data.calls) batches.set(iteration, data.calls);
    for (var call of data.calls || []) {
      calls.set(call.id, iteration);
      rt.restoreChildTool(step, call);
    }
    if (event.type === 'tool_result') rt.restoreChildTool(step, null, data);
  }
  for (var [index, part] of chunks) {
    var target = steps.get(index);
    // Provider IDs and normalized dispatch IDs can differ. Join within the same batch slot.
    var batch = batches.get(index) || [];
    var order = [];
    for (var request of part.tools) {
      if (!request) continue;
      var dispatched = batch[request.index];
      for (var candidate of batch) {
        if (request.id && (candidate.id === request.id || candidate.providerCallId === request.id)) {
          dispatched = candidate;
          break;
        }
      }
      if (dispatched && dispatched.function?.name === request.function.name) {
        var normalized = Object.assign({}, request, { id: dispatched.id, providerId: request.id });
        rt.restoreChildTool(target, normalized);
        order.push(dispatched.id);
      } else {
        var pending = request.id ? request : Object.assign({}, request, {
          id: 'partial_' + index + '_' + request.index, incomplete: true
        });
        rt.restoreChildTool(target, pending);
        order.push(pending.id);
      }
    }
    var sorted = [];
    for (var id of order) {
      for (var tool of target.toolCalls) {
        if (tool.id === id && !sorted.includes(tool)) sorted.push(tool);
      }
    }
    for (var other of target.toolCalls) {
      if (!sorted.includes(other)) sorted.push(other);
    }
    target.toolCalls = sorted;
    delete part.tools;
    var llm = target.llmCall || {};
    var parsed = se.resolveStreamEvidence(part.deltas, completed.get(index), batch, index);
    if (parsed.alternate) part.normalizedResponse = parsed.alternate;
    delete part.deltas;
    if (!Object.keys(part.signatures).length) delete part.signatures;
    else ms.mergeChildSignatures(part, llm);
    for (var key of ['content', 'thinking']) {
      var original = llm[key] || '';
      var replay = parsed[key] || '';
      if (!original || replay.startsWith(original)) part[key] = replay;
      else if (replay && !original.startsWith(replay)) {
        // Retain a conflicting version without overwriting a complete trace.
        part.replayed ||= {};
        part.replayed[key] = replay;
      }
    }
    target.llmCall = Object.assign(llm, part);
  }
  trace.steps = Array.from(steps.values()).sort(compareIterations);
}

function compareIterations(first, second) {
  return first.stepIndex - second.stepIndex;
}
