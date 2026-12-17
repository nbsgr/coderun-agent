// ==========================================
// PROPAGATE AN EARLY TERMINAL EXIT DURING SERVER DISCOVERY
// ==========================================

// An exit can arrive before the initial URL sniff finishes. Preserve it on both records.
export function settleBackgroundLaunch(session, result, task) {
  if (!task?.endedAt) return result;
  var cancelled = ['cancelled', 'cancel_requested', 'stopped'].includes(task.status);
  result.status = cancelled ? 'stopped' : task.status;
  result.exitCode = cancelled ? 130 : task.exitCode ?? null;
  result.success = result.status === 'completed' && result.exitCode === 0;
  result.message = 'Background command ended with status ' + result.status + '.';
  if (session.lastBackgroundExecution?.taskId === result.taskId) {
    Object.assign(session.lastBackgroundExecution, result, { endedAt: task.endedAt });
  }
  if (session.activeBackgroundExecId === result.taskId) {
    session.activeBackgroundExecId = null;
    session.lastBackgroundActive = false;
  }
  return result;
}
