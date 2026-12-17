// ==========================================
// TERMINAL HISTORY STATUS UPDATER
// ==========================================

var ACTIVE_TERMINAL_STATUS_MAP = {
  pending: true,
  running: true,
  waiting: true,
  waiting_for_input: true,
  submitted_to_terminal: true
};

// Check whether a persisted tool message corresponds to the exiting terminal task
function matchesTerminalMessage(msg, exitUpdate) {
  if (!msg || msg.role !== 'tool' || msg.tool_name !== 'run_terminal') {
    return false;
  }
  var res = msg.result;
  if (!res || typeof res !== 'object') {
    return false;
  }
  var statusKey = String(res.status || '').toLowerCase();
  if (!ACTIVE_TERMINAL_STATUS_MAP[statusKey]) {
    return false;
  }
  var targetTaskId = exitUpdate.taskId || exitUpdate.task_id || exitUpdate.terminalId || '';
  var msgTaskId = res.task_id || res.taskId || '';
  // A missing identifier cannot match an identified execution.
  if (targetTaskId || msgTaskId) return msgTaskId === targetTaskId;
  if (typeof exitUpdate.background === 'boolean' && typeof res.background === 'boolean') {
    return res.background === exitUpdate.background;
  }
  return true;
}

// Reconcile persisted run_terminal messages in UI history mirror when a task exits or stops
export function reconcileTerminalMessageStatus(sessionCtx, exitUpdate) {
  if (!sessionCtx || !exitUpdate || typeof exitUpdate !== 'object') {
    return false;
  }
  var mirror = Array.isArray(sessionCtx.immutableUiMessages) ? sessionCtx.immutableUiMessages : [];
  if (mirror.length === 0) {
    return false;
  }

  var exitCode = exitUpdate.exitCode !== undefined ? exitUpdate.exitCode : exitUpdate.exit_code;
  var isStopped = Boolean(exitUpdate.stopped || exitUpdate.cancelled || exitCode === 130);
  var nextStatus = isStopped
    ? 'stopped'
    : (exitCode == null ? 'unknown' : (exitCode === 0 ? 'completed' : 'failed'));
  var changed = false;
  var match = -1;

  for (var i = mirror.length - 1; i >= 0; i--) {
    var msg = mirror[i];
    if (!matchesTerminalMessage(msg, exitUpdate)) {
      continue;
    }
    if (match !== -1) return false;
    match = i;
  }
  if (match !== -1) {
    var matched = mirror[match];
    var updatedResult = Object.assign({}, matched.result, {
      status: nextStatus,
      outcomeStatus: nextStatus === 'completed' ? 'succeeded' : nextStatus,
      success: nextStatus === 'completed',
      exit_code: exitCode !== undefined ? exitCode : matched.result.exit_code,
      exitCode: exitCode !== undefined ? exitCode : matched.result.exitCode
    });
    if (isStopped && !updatedResult.stopped) {
      updatedResult.stopped = true;
    }
    mirror[match] = Object.assign({}, matched, { result: updatedResult });
    changed = true;
  }

  return changed;
}
