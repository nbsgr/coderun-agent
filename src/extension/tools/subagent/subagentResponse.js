// ==========================================
// SUBAGENT RESPONSE (HIDDEN SYNTHETIC TOOL)
// ==========================================

// Format synthetic subagent completion response event
export async function* subagentResponseTool(args) {
  var id = (args && (args.id || args.agentId || args.subagent_id))
    ? String(args.id || args.agentId || args.subagent_id).trim()
    : '';
  var name = (args && args.name) ? String(args.name).trim() : id;
  var role = (args && args.role) ? String(args.role).trim() : 'coder';
  var status = (args && args.status) ? String(args.status).trim() : 'completed';
  var output = (args && (args.output || args.summary || args.content)) || '';
  yield {
    type: 'tool_result',
    tool: 'subagent_response',
    tool_name: 'subagent_response',
    success: status !== 'failed',
    agentId: id,
    subagent_id: id,
    id: id,
    name: name,
    role: role,
    status: status,
    output: output,
    summary: output,
    args: args || {},
    result: args || {},
    message: 'Subagent response received.'
  };
}
