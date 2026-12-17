// ==========================================
// DELTA REVISION AND DUPLICATE PROTECTION
// ==========================================
// Rebase only fresh independent appends. Never apply stale metadata or rewinds.
export function checkRevision(head, delta, matched) {
  var revision = Number(head?.revision) || 0;
  if (delta.mutationId && !Number.isInteger(delta.baseRevision)) throw new Error('Missing conversation revision');
  if (delta.mutationId && head?.recentMutations?.includes(delta.mutationId)) return true;
  if (Number.isInteger(delta.baseRevision) && delta.baseRevision !== revision) {
    var rows = delta.upsertMessages || [];
    if (delta.truncateFromSeq || matched || !rows.length || delta.baseRevision > revision) {
      throw new Error('Stale conversation revision');
    }
    for (var row of rows) {
      if (!row.msgId || row.seq || row.role !== 'user') throw new Error('Stale conversation revision');
    }
    for (var key of Object.keys(delta)) {
      if (!['conversationId', 'mutationId', 'upsertMessages', 'baseRevision'].includes(key)) delete delta[key];
    }
  }
  return false;
}

// Keep a bounded receipt history. Stable message IDs also protect older retries.
export function advanceRevision(head, previous, delta) {
  head.revision = (Number(previous?.revision) || 0) + 1;
  if (delta.mutationId) {
    head.recentMutations = (previous?.recentMutations || []).slice(-31);
    head.recentMutations.push(delta.mutationId);
  }
}
