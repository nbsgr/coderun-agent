// ==========================================
// SUBAGENTS LIST TOOL
// ==========================================

import * as sc from '../../manager/subagents/subagentControlService.js';

// Format compact summary string of active and finished child subagents
function formatSubagentsSummary(list) {
  if (!Array.isArray(list) || list.length === 0) {
    return 'No child subagents found in this session.';
  }
  var lines = ['Found ' + list.length + ' child subagent(s):'];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item) continue;
    lines.push('- [' + String(item.role || 'coder').toUpperCase() + '] ' + (item.name || item.id) + ' (' + item.id + '): ' + (item.status || 'unknown') +
      ' (mode: ' + (item.execution || 'unknown') + ', session: ' + item.sessionId + ')');
  }
  return lines.join('\n');
}

// List all child subagents created in the active parent session
export async function* subagentsListTool(args, context) {
  var parentSessionId = context?.sessionId || 'default';

  yield {
    type: 'action',
    action: 'subagents_list',
    tool: 'subagents_list',
    tool_name: 'subagents_list',
    args: args
  };

  var list = await sc.listSubagentsWithTraces(parentSessionId, context?.extensionContext);
  var summaryMsg = formatSubagentsSummary(list);

  yield {
    type: 'tool_result',
    tool: 'subagents_list',
    tool_name: 'subagents_list',
    args: args,
    success: true,
    count: list.length,
    subagents: list,
    message: summaryMsg,
    output: summaryMsg
  };
}
