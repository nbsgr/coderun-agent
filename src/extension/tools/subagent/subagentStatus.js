// ==========================================
// SUBAGENT STATUS TOOL
// ==========================================

import * as fc from '../../manager/subagents/findChildSession.js';
import * as fr from '../../manager/subagents/childFilesRead.js';
import * as mm from '../../context/session/memoryManager.js';
import * as as from '../../agents/state/agentState.js';
import * as sl from '../../agents/subagents/subagentLifecycle.js';

// Inspect current lifecycle state, modified files, and partial results for one subagent
export async function* subagentStatusTool(args, context) {
  var agentId = (args && (args.agentId || args.subagent_id || args.id))
    ? String(args.agentId || args.subagent_id || args.id).trim()
    : '';
  var parentSessionId = context?.sessionId || 'default';

  if (!agentId) {
    yield {
      type: 'tool_result',
      tool: 'subagent_status',
      tool_name: 'subagent_status',
      args: args,
      success: false,
      message: 'subagent_status requires agentId.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'subagent_status',
    tool: 'subagent_status',
    tool_name: 'subagent_status',
    args: args,
    agentId: agentId,
    subagent_id: agentId,
    id: agentId
  };

  var sub = await fc.findChildSession(agentId, parentSessionId, context?.extensionContext);
  if (!sub) {
    yield {
      type: 'tool_result',
      tool: 'subagent_status',
      tool_name: 'subagent_status',
      args: args,
      success: false,
      agentId: agentId,
      subagent_id: agentId,
      id: agentId,
      message: "Subagent '" + agentId + "' not found in this session."
    };
    return;
  }

  var liveState = sub.result ? sub.status : as.getState(sub.sessionId);
  var filesMod = mm.getFilesModified(sub.sessionId);
  var filesCreated = mm.getFilesCreated(sub.sessionId);
  var filesRead = fr.childFilesRead(sub);
  var elapsed = sub.completedAt ? (sub.completedAt - sub.startedAt) : (Date.now() - sub.startedAt);

  yield {
    type: 'tool_result',
    tool: 'subagent_status',
    tool_name: 'subagent_status',
    args: args,
    success: true,
    agentId: agentId,
    subagent_id: agentId,
    id: agentId,
    sessionId: sub.sessionId,
    name: sub.identity?.name || sub.name || agentId,
    role: sub.role || (sub.identity && sub.identity.role) || 'coder',
    task: sub.identity?.task || sub.task || '',
    execution: sub.identity?.execution || sub.execution,
    lifecycle_status: sub.status || 'running',
    status: sub.status || liveState,
    current_agent_state: liveState,
    progress: sl.canStop(sub.status) ? 'in_progress' : sub.status,
    current_activity: liveState,
    started_at: sub.startedAt,
    elapsed_time_ms: elapsed,
    current_iteration: sub.currentIteration || 0,
    files_read: filesRead,
    files_modified: sub.result?.files_modified || filesMod,
    files_created: sub.result?.files_created || filesCreated,
    tools_executed: sub.toolsExecuted || 0,
    tools_used: (sub.trace && Array.isArray(sub.trace.toolsUsed)) ? sub.trace.toolsUsed : [],
    latest_result: sub.result || null,
    output: (sub.result && (sub.result.output || sub.result.summary || sub.result.content)) || ("Subagent '" + agentId + "' status is " + (sub.status || liveState) + "."),
    summary: (sub.result && (sub.result.summary || sub.result.output || sub.result.content)) || '',
    message: "Subagent '" + agentId + "' status: " + (sub.status || liveState) + (sub.status === 'completed' ? '. Task completed.' : '.'),
    error: sub.error || null,
    can_resume: sl.canResume(sub.status || sub.sessionId),
    can_stop: sl.canStop(sub.status || sub.sessionId)
  };
}
