// ==========================================
// COMBINE MATCHING CHILD TRACE EVIDENCE
// ==========================================

import * as ms from './mergeChildSignatures.js';

// Retain complementary steps even when both sources have terminal timestamps.
export function mergeChildTrace(current, incoming) {
  if (!incoming) return current;
  if (!current) return structuredClone(incoming);
  var primary = terminalRank(incoming) > terminalRank(current) ? incoming : current;
  var secondary = primary === current ? incoming : current;
  var trace = fillMissing(primary, secondary);
  trace.finalResponse = fillMissing(primary.finalResponse, secondary.finalResponse);
  var steps = new Map();
  for (var source of [primary, secondary]) {
    for (var [position, step] of (source.steps || []).entries()) {
      var index = step.stepIndex ?? position + 1;
      var old = steps.get(index);
      var merged = fillMissing(old, step);
      merged.stepIndex = index;
      merged.llmCall = fillMissing(old?.llmCall, step.llmCall);
      if (old?.llmCall?.signatures && step.llmCall?.signatures) {
        merged.llmCall.signatures = step.llmCall.signatures;
        ms.mergeChildSignatures(merged.llmCall, old.llmCall);
      }
      var calls = new Map();
      for (var item of [old, step]) {
        for (var tool of item?.toolCalls || item?.tools || []) {
          var id = tool.id || Symbol();
          calls.set(id, fillMissing(calls.get(id), tool));
        }
      }
      merged.toolCalls = Array.from(calls.values());
      steps.set(index, merged);
    }
  }
  trace.steps = Array.from(steps.values());
  return structuredClone(trace);
}

// Interrupted snapshots are provisional even when they have a timestamp.
function terminalRank(trace) {
  if (!trace.completedAt) return 0;
  return ['completed', 'failed', 'cancelled', 'stopped', 'max_iterations'].includes(trace.status) ? 2 : 1;
}

// Never splice unrelated strings or replace an existing result with a shorter prefix.
function fillMissing(primary, secondary) {
  var result = Object.assign({}, primary);
  for (var [key, value] of Object.entries(secondary || {})) {
    var old = result[key];
    if (old == null || old === '' || (['content', 'text', 'thinking', 'output'].includes(key) &&
        typeof value === 'string' && typeof old === 'string' && value.startsWith(old))) result[key] = value;
  }
  return result;
}
