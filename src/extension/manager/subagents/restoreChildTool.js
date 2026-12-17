// ==========================================
// RESTORE ONE CHILD TOOL EXECUTION
// ==========================================
// Keep provider arguments, dispatched arguments and the complete execution payload distinct.
export function restoreChildTool(step, call, data) {
  var id = call?.id || data?.tcId;
  if (!id) return;
  var tool;
  for (var existing of step.toolCalls) {
    if (existing.id === id) tool = existing;
  }
  if (!tool) {
    tool = { id, success: false, outcomeStatus: 'interrupted' };
    step.toolCalls.push(tool);
  }
  if (call) {
    if (call.incomplete) tool.incomplete = true;
    tool.toolName = call.function?.name || tool.toolName;
    if (call.providerId || call.providerCallId) tool.providerId = call.providerId || call.providerCallId;
    var original = call.originalArguments ?? call.function?.arguments;
    if (original !== undefined && !(typeof tool.arguments === 'string' && tool.arguments.startsWith(original))) {
      tool.arguments = original;
    }
    tool.input ??= tool.arguments;
  }
  if (!data) return;
  var raw = data.result;
  tool.toolName = data.toolName || tool.toolName;
  tool.input = data.args ?? tool.input;
  tool.rawResult = raw;
  if (raw != null) delete tool.rawResultUnavailable;
  tool.output = raw?.content ?? raw?.output ?? raw?.message ?? raw;
  var failure = failureStatus(raw);
  tool.success = !failure;
  tool.outcomeStatus = failure || raw?.outcomeStatus || 'succeeded';
}

// A legacy status can be the only recorded indication of failure.
function failureStatus(raw) {
  for (var value of [raw?.outcomeStatus, raw?.status]) {
    var status = String(value || '').toLowerCase();
    if (['failed', 'denied', 'cancelled', 'canceled', 'interrupted', 'error', 'stopped', 'timeout', 'timed_out'].includes(status)) return status;
  }
  if (raw?.denied || raw?.rejected) return 'denied';
  if (raw?.cancelled || raw?.stopped) return 'cancelled';
  if (raw?.success === false || raw?.isError || raw?.timedOut || raw?.error) return 'failed';
  return '';
}
