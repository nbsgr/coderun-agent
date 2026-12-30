// ==========================================
// HISTORY TOOL STATUS RECONCILER
// ==========================================

import * as tx from './toolCardRenderer.js';

var ASYNC_HISTORY_TOOLS = {
  spawn_subagent: true,
  resume_subagent: true,
  run_terminal: true
};

var TRANSIENT_HISTORY_STATUS_SET = {
  pending: true,
  running: true,
  waiting: true,
  waiting_for_input: true,
  submitted_to_terminal: true
};

// Inspect subsequent turn messages to find settled subagent or stop_terminal signals
function findSubsequentSettlement(turnBotMessages, currentIndex, toolName, toolArgs, resultObj) {
  if (!Array.isArray(turnBotMessages)) return null;

  if (toolName === 'spawn_subagent' || toolName === 'resume_subagent') {
    var targetSubId = (resultObj && (resultObj.subagent_id || resultObj.agentId || resultObj.id)) ||
      (toolArgs && (toolArgs.subagent_id || toolArgs.agentId || toolArgs.id)) || '';
    var savedStatus = resultObj?.status;
    if (['cancelled', 'interrupted', 'max_iterations', 'stopped'].includes(savedStatus)) return savedStatus;
    if (!targetSubId) return null;
    for (var si = currentIndex + 1; si < turnBotMessages.length; si++) {
      var m = turnBotMessages[si];
      if (!m || m.role !== 'tool' || !['spawn_subagent', 'subagent_response', 'wait_for_subagent'].includes(m.tool_name)) continue;
      var sRes = m.result && typeof m.result === 'object' ? m.result : {};
      var sArgs = m.args && typeof m.args === 'object' ? m.args : {};
      var mSubId = sRes.subagent_id || sRes.agentId || sRes.id || sArgs.subagent_id || sArgs.agentId || sArgs.id || '';
      if (mSubId === targetSubId) {
        var session = sRes.subagentSessionId || sRes.args?.subagentSessionId;
        if (m.tool_name === 'wait_for_subagent' && !session) continue;
        if (resultObj?.subagentSessionId && session && resultObj.subagentSessionId !== session) continue;
        if (m.tool_name === 'spawn_subagent') break;
        var rawSr = String(sRes.status || '').toLowerCase();
        if (['stopped', 'cancelled', 'interrupted', 'max_iterations'].includes(rawSr)) return rawSr;
        if (rawSr === 'failed' || rawSr === 'error' || sRes.success === false) return 'error';
        return 'success';
      }
    }
  }

  if (toolName === 'run_terminal' && TRANSIENT_HISTORY_STATUS_SET[resultObj.status] && resultObj.success !== false) {
    var isBg = Boolean((resultObj && resultObj.background === true) || (toolArgs && (toolArgs.background === true || toolArgs.is_background === true)));
    for (var ti = currentIndex + 1; ti < turnBotMessages.length; ti++) {
      var tm = turnBotMessages[ti];
      if (!tm || tm.role !== 'tool' || tm.tool_name !== 'stop_terminal' || tm.result?.success !== true) continue;
      var tArgs = (tm.args && typeof tm.args === 'object') ? tm.args : ((tm.result && tm.result.args) || {});
      var task = tArgs.task_id || tm.result.task_id || tm.result.taskId;
      if (task) {
        if (task === (resultObj.task_id || resultObj.taskId)) return 'stopped';
        continue;
      }
      var target = String((tArgs && tArgs.target) || (tm.result && tm.result.target) || 'foreground').toLowerCase();
      if (target === 'all' || (isBg && (target === 'background' || target === 'bg')) || (!isBg && (target === 'foreground' || target === 'main'))) {
        return 'stopped';
      }
    }
  }

  return null;
}

// Resolve accurate card status during history load without misclassifying plan or state-check tools
export function resolveHistoryToolStatus(turnBotMessages, currentIndex, toolName, toolArgs, resultObj, isActiveLiveChat) {
  if (!resultObj || typeof resultObj !== 'object') {
    return 'success';
  }

  var settledFromLater = findSubsequentSettlement(turnBotMessages, currentIndex, toolName, toolArgs, resultObj);
  if (settledFromLater) {
    return settledFromLater;
  }

  var rawOutcome = String(resultObj.outcomeStatus || '').toLowerCase();
  if (rawOutcome === 'denied' || resultObj.denied === true || resultObj.rejected === true) return 'denied';
  if (rawOutcome === 'cancelled' || rawOutcome === 'canceled' || resultObj.cancelled === true || resultObj.canceled === true) return 'cancelled';
  if (rawOutcome === 'stopped' || resultObj.stopped === true) return 'stopped';
  if (rawOutcome === 'timeout' || rawOutcome === 'timed_out' || rawOutcome === 'timedout' || resultObj.timedOut === true || resultObj.timeout === true) return 'timeout';
  if (rawOutcome === 'unknown') return 'unknown';
  if (rawOutcome === 'failed' || rawOutcome === 'fail' || rawOutcome === 'error') return 'error';
  if (toolName === 'run_terminal' && TRANSIENT_HISTORY_STATUS_SET[resultObj.status] &&
      resultObj.success !== false && resultObj.exit_code == null && resultObj.exitCode == null && isActiveLiveChat) {
    return resultObj.waiting_for_input || ['waiting_for_input', 'waiting'].includes(resultObj.status) ? 'waiting' : 'running';
  }
  if (rawOutcome === 'succeeded' || rawOutcome === 'success' || rawOutcome === 'completed') return 'success';

  var rawStatus = String(resultObj.status || '').toLowerCase();
  if ((toolName === 'create_plan' || toolName === 'update_plan') && rawStatus === 'interrupted' && resultObj.plan && !resultObj.error) {
    return 'success';
  }
  if (rawStatus === 'denied') return 'denied';
  if (rawStatus === 'cancelled' || rawStatus === 'canceled') return 'cancelled';
  if (rawStatus === 'stopped') return 'stopped';
  if (rawStatus === 'timeout' || rawStatus === 'timed_out') return 'timeout';
  if (rawStatus === 'interrupted') {
    return 'interrupted';
  }

  var isPendingPlaceholder = rawStatus === 'pending' && resultObj.message === 'Pending execution...';
  if (isPendingPlaceholder) {
    return isActiveLiveChat ? 'running' : 'interrupted';
  }

  if (ASYNC_HISTORY_TOOLS[toolName] && TRANSIENT_HISTORY_STATUS_SET[rawStatus]) {
    if (isActiveLiveChat) {
      return 'running';
    }
    if (toolName === 'spawn_subagent' || toolName === 'resume_subagent') {
      if (resultObj.subagentSessionId && resultObj.success !== false) return 'interrupted';
      return resultObj.success === false ? 'error' : 'success';
    }
    var hasCommand = Boolean(resultObj.command || (toolArgs && (toolArgs.command || toolArgs.cmd || toolArgs.commandLine)) || resultObj.background === true);
    if (!hasCommand) {
      return resultObj.success === false ? 'error' : 'success';
    }
    if (resultObj.exit_code === 0) return 'success';
    if (resultObj.exit_code != null && resultObj.exit_code !== 0) return 'error';
    return 'stopped';
  }

  if (resultObj.success === false) {
    return 'error';
  }
  if (resultObj.exit_code != null && resultObj.exit_code !== 0) {
    return 'error';
  }
  if (resultObj.success === true || resultObj.exit_code === 0) {
    return 'success';
  }
  return tx.resolveUiToolOutcomeStatus(resultObj);
}
