// ==========================================
// PAUSE SUBAGENT TOOL
// ==========================================

import * as sm from '../../agents/subagents/subagentManager.js';

// Suspend a running child subagent at the next iteration boundary
export async function* pauseSubagentTool(args, context) {
  var agentId = (args && (args.agentId || args.subagent_id || args.id))
    ? String(args.agentId || args.subagent_id || args.id).trim()
    : '';
  var parentSessionId = context ? context.sessionId : 'default';

  if (!agentId) {
    yield {
      type: 'tool_result',
      tool: 'pause_subagent',
      tool_name: 'pause_subagent',
      args: args,
      success: false,
      message: 'pause_subagent requires agentId.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'pause_subagent',
    tool: 'pause_subagent',
    tool_name: 'pause_subagent',
    args: args,
    agentId: agentId,
    subagent_id: agentId
  };

  try {
    var res = sm.pauseSubagent(agentId, parentSessionId);
    yield {
      type: 'tool_result',
      tool: 'pause_subagent',
      tool_name: 'pause_subagent',
      args: args,
      success: true,
      agentId: agentId,
      subagent_id: agentId,
      status: (res && res.status) || 'paused',
      message: "Subagent '" + agentId + "' paused."
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'pause_subagent',
      tool_name: 'pause_subagent',
      args: args,
      success: false,
      agentId: agentId,
      subagent_id: agentId,
      message: err && err.message ? err.message : String(err)
    };
  }
}
