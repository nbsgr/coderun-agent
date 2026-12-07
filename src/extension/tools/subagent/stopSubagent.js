// ==========================================
// STOP SUBAGENT TOOL
// ==========================================

import * as sm from '../../agents/subagents/subagentManager.js';

// Permanently stop a running or paused child subagent
export async function* stopSubagentTool(args, context) {
  var agentId = (args && (args.agentId || args.subagent_id || args.id))
    ? String(args.agentId || args.subagent_id || args.id).trim()
    : '';
  var reason = (args && args.reason) ? String(args.reason).trim() : 'Stopped by user';
  var parentSessionId = context ? context.sessionId : 'default';

  if (!agentId) {
    yield {
      type: 'tool_result',
      tool: 'stop_subagent',
      tool_name: 'stop_subagent',
      args: args,
      success: false,
      message: 'stop_subagent requires agentId.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'stop_subagent',
    tool: 'stop_subagent',
    tool_name: 'stop_subagent',
    args: args,
    agentId: agentId,
    subagent_id: agentId,
    reason: reason
  };

  try {
    var res = sm.stopSubagent(agentId, parentSessionId, reason);
    yield {
      type: 'tool_result',
      tool: 'stop_subagent',
      tool_name: 'stop_subagent',
      args: args,
      success: true,
      agentId: agentId,
      subagent_id: agentId,
      status: (res && res.status) || 'stopped',
      message: "Subagent '" + agentId + "' stopped successfully."
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'stop_subagent',
      tool_name: 'stop_subagent',
      args: args,
      success: false,
      agentId: agentId,
      subagent_id: agentId,
      message: err && err.message ? err.message : String(err)
    };
  }
}
