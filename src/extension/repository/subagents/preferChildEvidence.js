// ==========================================
// RANK VERIFIED CHILD HISTORY
// ==========================================
// A terminal result and matched execution evidence outrank a longer unfinished stream.
export function preferChildEvidence(candidate, previous) {
  if (!previous?.length) return true;
  var next = score(candidate);
  var old = score(previous);
  for (var index = 0; index < next.length; index++) {
    if (old[index] !== next[index]) return next[index] > old[index];
  }
  return false;
}

function score(events) {
  var final = 0;
  var outputs = new Set();
  var text = 0;
  var context = 0;
  for (var event of events) {
    var data = event.data;
    if (event.type === 'child_result') final = 2;
    if (event.type === 'child_snapshot' && data.trace?.completedAt) final = Math.max(final, 1);
    if (event.type === 'tool_result') outputs.add(data.tcId);
    if (data.chunk) text += (data.chunk.content?.length || 0) + (data.chunk.thinking?.length || 0);
    if (data.context) context = 1;
  }
  return [final, events[0]?.damaged ? 0 : 1, outputs.size, text, context, events.length];
}
