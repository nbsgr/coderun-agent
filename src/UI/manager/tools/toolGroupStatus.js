export function active(status) {
  return ['pending', 'waiting', 'running', 'started', 'executing'].includes(status);
}

export function aggregate(entries) {
  var failures = 0;
  var running = false;
  var waiting = false;
  var denied = 0;
  var stopped = false;
  var interrupted = false;
  var unknown = false;
  for (var entry of entries) {
    var status = entry.status;
    if (status === 'waiting') waiting = true;
    else if (active(status)) running = true;
    else if (['denied', 'rejected'].includes(status)) denied++;
    else if (['stopped', 'cancelled', 'canceled'].includes(status)) stopped = true;
    else if (['interrupted', 'max_iterations'].includes(status)) interrupted = true;
    else if (['failed', 'error', 'timeout', 'timed_out', 'timedout'].includes(status)) failures++;
    else if (!['success', 'completed', 'succeeded'].includes(status)) unknown = true;
  }
  var issue = failures ? failures + ' Failed' : '';
  if (denied) issue += (issue ? ' · ' : '') + denied + ' Denied';
  if (running || waiting) {
    return { status: 'running', label: (running ? 'Running' : 'Waiting') + (issue ? ' · ' + issue : '') };
  }
  if (issue) return { status: 'failed', label: issue };
  if (interrupted) return { status: 'interrupted', label: 'Interrupted' };
  if (stopped) return { status: 'stopped', label: 'Stopped' };
  if (unknown) return { status: 'unknown', label: 'Finished' };
  return { status: 'completed', label: 'Completed' };
}

export function isBoundary(event) {
  var msg = event.message;
  if (msg && typeof msg === 'object') return Boolean(msg.content?.trim?.() || msg.thinking?.trim?.());
  return ['content', 'thinking'].includes(event.type) && Boolean(event.content?.trim?.());
}
