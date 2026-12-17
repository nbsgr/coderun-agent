// ==========================================
// ENRICH HISTORICAL CHILD TRACE FIELDS
// ==========================================
import * as tr from '../traces/traceRedactor.js';
import * as rs from './restoreChildSession.js';
import * as ut from 'node:util';

// Preserve the original summary alongside any verified execution payload.
export function enrichChildTrace(trace, events, report) {
  if (!events?.length || events[0].damaged || !trace.completedAt) return;
  var restored = tr.redactSensitiveData(rs.restoreChildSession(trace.parentSessionId, trace.sessionId, events, null, trace).trace);
  for (var key of ['inputMessages', 'contextPrompt']) {
    if (restored[key] && !trace[key]) trace[key] = restored[key];
  }
  for (var key of ['text', 'thinking']) {
    var previous = trace.finalResponse?.[key];
    var recovered = restored.finalResponse?.[key];
    if (typeof recovered === 'string' && recovered && (!previous ||
        (typeof previous === 'string' && recovered.length > previous.length && recovered.startsWith(previous)))) {
      trace.finalResponse ||= {};
      trace.finalResponse[key] = restored.finalResponse[key];
    }
  }
  for (var [position, step] of trace.steps.entries()) {
    var index = step.stepIndex ?? position + 1;
    for (var replay of restored.steps) {
      if (replay.stepIndex !== index) continue;
      step.llmCall ||= {};
      for (var field of ['content', 'thinking', 'thinkingKey', 'signatures']) {
        if (!step.llmCall[field] && replay.llmCall?.[field]) step.llmCall[field] = replay.llmCall[field];
      }
      for (var tool of step.toolCalls || []) {
        for (var source of replay.toolCalls || []) {
          if (!tool.id || source.id !== tool.id || tool.toolName !== source.toolName) continue;
          if (source.rawResult == null) {
            tool.rawResultUnavailable = true;
            report.unavailable++;
            continue;
          }
          if (tool.rawResult?.args === '[Circular]' && source.rawResult.args != null) {
            tool.rawResult.args = source.rawResult.args;
            report.sharedArguments++;
          }
          if (tool.rawResult != null && !ut.isDeepStrictEqual(tool.rawResult, source.rawResult)) throw new Error('Conflicting child execution');
          if (tool.rawResult == null) report.childResults++;
          tool.rawResult = source.rawResult;
          if (source.input != null) tool.executionArguments ??= source.input;
          if (source.arguments != null) tool.arguments ??= source.arguments;
          delete tool.rawResultUnavailable;
        }
      }
    }
  }
}
