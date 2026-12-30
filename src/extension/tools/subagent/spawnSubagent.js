// ==========================================
// SPAWN SUBAGENT TOOL
// ==========================================

import * as sm from '../../agents/subagents/subagentManager.js';
import * as sr from '../shared/subagentResponseHelper.js';

// Launch a child subagent either asynchronously or awaiting completion
export async function* spawnSubagentTool(args, context) {
  var role = (args && args.role) ? String(args.role).trim() : 'coder';
  var task = (args && args.task) ? String(args.task).trim() : '';
  var id = (args && (args.id || args.agentId || args.subagent_id))
    ? String(args.id || args.agentId || args.subagent_id).trim()
    : ('subagent_' + role + '_' + Date.now());
  var name = (args && args.name) ? String(args.name).trim() : (role || id);
  var subContext = (args && args.context) ? String(args.context) : '';
  var rawExec = (args && args.execution) ? String(args.execution).trim().toLowerCase() : 'async';
  if (rawExec === 'sync') {
    rawExec = 'async';
    console.debug('[SUBAGENT] Deprecated execution="sync" alias normalized to background/async mode.');
  }
  var execution = rawExec === 'wait'
    ? 'wait'
    : ((rawExec === 'background' || rawExec === 'async' || rawExec === 'parallel') ? rawExec : 'async');
  var isWait = execution === 'wait';

  if (!task) {
    yield {
      type: 'tool_result',
      tool: 'spawn_subagent',
      tool_name: 'spawn_subagent',
      args: args,
      success: false,
      message: 'spawn_subagent requires a task description.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'spawn_subagent',
    tool: 'spawn_subagent',
    tool_name: 'spawn_subagent',
    agentId: id,
    subagent_id: id,
    id: id,
    role: role,
    name: name,
    task: task,
    execution: execution
  };

  try {
    var parentCtx = {
      executionBudget: context?.executionBudget,
      acceptDelivery: context?.acceptDelivery,
      extensionContext: context?.extensionContext,
      journal: context?.journal,
      workspace: context ? context.workspace : '',
      sessionId: context?.sessionId || 'default',
      config: context ? context.config : {},
      sendEvent: context ? context.sendEvent : null,
      askPermission: context ? context.askPermission : null,
      signal: context ? context.signal : null,
      agentRunner: context ? context.agentRunner : null,
      agentId: context ? context.agentId : null,
      rootSessionId: context ? context.rootSessionId : null,
      shareAttachments: context?.shareAttachments === true,
      attachments: context?.shareAttachments ? context.attachments : [],
      images: context?.shareAttachments ? context.images : []
    };

    var launched = sm.spawnSubagent({
      id: id,
      agentId: id,
      subagent_id: id,
      name: name,
      role: role,
      task: task,
      context: subContext,
      execution: execution
    }, parentCtx);

    if (isWait) {
      var waitResult = await launched.promise;
      var formatted = sr.formatAndEmitSubagentCompletion({
        id: id,
        name: name,
        role: role,
        task: task,
        result: waitResult,
        sendEvent: parentCtx.sendEvent
      });

      yield {
        type: 'tool_result',
        tool: 'spawn_subagent',
        tool_name: 'spawn_subagent',
        args: args,
        success: waitResult && waitResult.success !== false,
        agentId: id,
        subagent_id: id,
        id: id,
        role: role,
        name: name,
        task: task,
        execution: execution,
        subagentSessionId: launched.sessionId,
        status: formatted.wsStatus,
        result: waitResult,
        output: formatted.finalOutputText,
        summary: formatted.subSummary,
        message: waitResult && waitResult.success !== false
          ? "Subagent '" + name + "' completed task."
          : "Subagent '" + name + "' ended with status " + formatted.wsStatus + "."
      };
      return;
    }

    var startedAt = launched.startedAt;
    yield {
      type: 'tool_result',
      tool: 'spawn_subagent',
      tool_name: 'spawn_subagent',
      args: args,
      success: true,
      agentId: id,
      subagent_id: id,
      id: id,
      role: role,
      name: name,
      task: task,
      execution: execution,
      subagentSessionId: launched.sessionId,
      status: 'running',
      started_at: startedAt,
      output: "Subagent '" + name + "' is running on the assigned task and will return the response (id: " + id + ", mode: " + execution + ", started_at: " + startedAt + ").",
      message: "Subagent '" + name + "' (" + id + ") started successfully in non-blocking " + execution + " mode (started_at: " + startedAt + "). It is running on the assigned task and will return the response.",
      result: {
        agentId: id,
        subagent_id: id,
        id: id,
        role: role,
        name: name,
        task: task,
        execution: execution,
        status: 'running',
        started_at: startedAt,
        summary: "Subagent '" + name + "' is running on the assigned task and will return the response.",
        output: "Subagent '" + name + "' is running on the assigned task and will return the response."
      }
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'spawn_subagent',
      tool_name: 'spawn_subagent',
      args: args,
      success: false,
      agentId: id,
      subagent_id: id,
      id: id,
      role: role,
      name: name,
      message: err && err.message ? err.message : String(err)
    };
  }
}
