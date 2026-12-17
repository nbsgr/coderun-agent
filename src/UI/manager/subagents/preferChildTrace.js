// ==========================================
// COMPARE CHILD TRACE SNAPSHOTS
// ==========================================
var terminal = new Set(['completed', 'failed', 'stopped', 'interrupted', 'cancelled', 'max_iterations']);

// Keep a terminal snapshot ahead of stale progress, then compare recorded work.
export function preferChildTrace(current, incoming, status) {
  if (!incoming) return false;
  if (status === 'completed' && incoming.status !== 'completed') return false;
  if (terminal.has(status) && !terminal.has(incoming.status)) return false;
  if (!current) return true;
  if (current.sessionId && incoming.sessionId && current.sessionId !== incoming.sessionId) return false;
  var left = rank(current);
  var right = rank(incoming);
  for (var index = 0; index < right.length; index++) {
    if (right[index] !== left[index]) return right[index] > left[index];
  }
  return false;
}

function rank(trace) {
  var tools = 0;
  var results = 0;
  var text = 0;
  for (var step of trace.steps || []) {
    tools += step.toolCalls?.length || 0;
    for (var tool of step.toolCalls || []) {
      if (tool.rawResult != null) results++;
    }
    text += (step.llmCall?.thinking?.length || 0) + (step.llmCall?.content?.length || 0);
  }
  var complete = terminal.has(trace.status) && trace.status !== 'interrupted';
  return [Number(terminal.has(trace.status)), Number(complete), results, tools, text,
    trace.finalResponse?.text?.length || 0, trace.steps?.length || 0, trace.completedAt || 0, trace.updatedAt || 0];
}
