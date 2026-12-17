// ==========================================
// RELEASE A CHILD PAUSE WAITER
// ==========================================
// Clear references before waking the loop so a second pause has its own promise.
export function releaseSubagentPause(record) {
  var pause = record.pauseSignal;
  var resume = pause.resumeResolve;
  pause.paused = false;
  pause.resumePromise = null;
  pause.resumeResolve = null;
  record.safePaused = false;
  if (resume) resume();
}
