// ==========================================
// SUBAGENTS LIST TOOL
// ==========================================

import * as sm from '../../agents/subagents/subagentManager.js';

// List all child subagents created in the active parent session
export async function* subagentsListTool(args, context) {
  var parentSessionId = context ? context.sessionId : 'default';

  yield {
    type: 'action',
    action: 'subagents_list',
    tool: 'subagents_list',
    tool_name: 'subagents_list',
    args: args
  };

  var list = sm.listSubagents(parentSessionId);

  yield {
    type: 'tool_result',
    tool: 'subagents_list',
    tool_name: 'subagents_list',
    args: args,
    success: true,
    count: list.length,
    subagents: list
  };
}
