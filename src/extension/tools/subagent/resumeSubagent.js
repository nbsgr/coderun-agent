// ==========================================
// RESUME SUBAGENT TOOL
// ==========================================

import * as sm from '../../agents/subagents/subagentManager.js';

// Resume a paused child subagent from its suspended state
export async function* resumeSubagentTool(args, context) {
  var agentId = (args && (args.agentId || args.subagent_id || args.id))
    ? String(args.agentId || args.subagent_id || args.id).trim()
    : '';
  var parentSessionId = context ? context.sessionId : 'default';

  if (!agentId) {
    yield {
      type: 'tool_result',
      tool: 'resume_subagent',
      tool_name: 'resume_subagent',
      args: args,
      success: false,
      message: 'resume_subagent requires agentId.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'resume_subagent',
    tool: 'resume_subagent',
    tool_name: 'resume_subagent',
    args: args,
    agentId: agentId,
    subagent_id: agentId
  };

  try {
    var res = sm.resumeSubagent(agentId, parentSessionId);
    yield {
      type: 'tool_result',
      tool: 'resume_subagent',
      tool_name: 'resume_subagent',
      args: args,
      success: true,
      agentId: agentId,
      subagent_id: agentId,
      status: (res && res.status) || 'running',
      message: "Subagent '" + agentId + "' resumed."
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'resume_subagent',
      tool_name: 'resume_subagent',
      args: args,
      success: false,
      agentId: agentId,
      subagent_id: agentId,
      message: err && err.message ? err.message : String(err)
    };
  }
}
