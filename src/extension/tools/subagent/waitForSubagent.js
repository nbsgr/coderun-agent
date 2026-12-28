// ==========================================
// WAIT FOR SUBAGENT TOOL
// ==========================================

import * as fc from '../../manager/subagents/findChildSession.js';
import * as sm from '../../agents/subagents/subagentManager.js';
import * as sr from '../shared/subagentResponseHelper.js';

// Block until an asynchronous subagent reaches a terminal state and emit its summary
export async function* waitForSubagentTool(args, context) {
  var agentId = (args && (args.agentId || args.subagent_id || args.id))
    ? String(args.agentId || args.subagent_id || args.id).trim()
    : '';
  var parentSessionId = context?.sessionId || 'default';

  if (!agentId) {
    yield {
      type: 'tool_result',
      tool: 'wait_for_subagent',
      tool_name: 'wait_for_subagent',
      args: args,
      success: false,
      message: 'wait_for_subagent requires agentId.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'wait_for_subagent',
    tool: 'wait_for_subagent',
    tool_name: 'wait_for_subagent',
    args: args,
    agentId: agentId,
    subagent_id: agentId
  };

  try {
    var sub = await fc.findChildSession(agentId, parentSessionId, context?.extensionContext);
    var result = sub?.promise ? await sub.promise : sub?.result || await sm.waitForSubagent(agentId, parentSessionId);
    if (!result) throw new Error('Subagent has no available result.');
    agentId = sub?.identity?.id || sub?.agentId || agentId;
    var subName = sub?.identity?.name || sub?.name || agentId;
    var subRole = (sub && (sub.role || (sub.identity && sub.identity.role))) || 'coder';
    var subTask = sub?.identity?.task || sub?.task || '';

    var formatted = sr.formatAndEmitSubagentCompletion({
      id: agentId,
      name: subName,
      role: subRole,
      task: subTask,
      result: result,
      execution: sub?.identity?.execution || sub?.execution,
      sendEvent: context ? context.sendEvent : null
    });

    yield {
      type: 'tool_result',
      tool: 'wait_for_subagent',
      tool_name: 'wait_for_subagent',
      args: args,
      success: result && result.success !== false,
      agentId: agentId,
      subagent_id: agentId,
      subagentSessionId: result.sessionId || sub?.sessionId,
      execution: sub?.identity?.execution || sub?.execution,
      status: formatted.wsStatus,
      output: formatted.finalOutputText,
      summary: formatted.subSummary,
      message: "Subagent '" + agentId + "' completed with status: " + formatted.wsStatus,
      result: result
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'wait_for_subagent',
      tool_name: 'wait_for_subagent',
      args: args,
      success: false,
      agentId: agentId,
      subagent_id: agentId,
      message: err && err.message ? err.message : String(err)
    };
  }
}
