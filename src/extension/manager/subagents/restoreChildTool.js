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
    tool.toolName = call.function?.name || tool.toolName;
    if (call.providerId || call.providerCallId) tool.providerId = call.providerId || call.providerCallId;
    tool.arguments = call.function?.arguments;
    tool.input ??= tool.arguments;
  }
  if (!data) return;
  var raw = data.result;
  tool.toolName = data.toolName || tool.toolName;
  tool.input = data.args ?? tool.input;
  tool.rawResult = raw;
  tool.output = raw?.content ?? raw?.output ?? raw?.message ?? raw;
  tool.success = raw?.success !== false && !raw?.denied;
  tool.outcomeStatus = raw?.outcomeStatus || (tool.success ? 'succeeded' : 'failed');
}
