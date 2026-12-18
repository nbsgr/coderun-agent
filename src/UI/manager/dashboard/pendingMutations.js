// ==========================================
// TRANSIENT UI MUTATION RECEIPTS
// ==========================================
// Keep live request IDs out of webview snapshots and canonical history.
export var pending = new Map();
export var failed = new Set();

// Track independent requests until each receives its own acknowledgement.
export function begin(id, mutationId) {
  var receipts = pending.get(id) || new Set();
  receipts.add(mutationId);
  pending.set(id, receipts);
}

export function settle(id, mutationId, rejected) {
  var receipts = pending.get(id);
  if (receipts && receipts.delete(mutationId) && !receipts.size) pending.delete(id);
  if (rejected) failed.add(id);
}

// A failed draft remains protected until explicit reload or removal.
export function hasDraft(id) {
  return pending.has(id) || failed.has(id);
}
