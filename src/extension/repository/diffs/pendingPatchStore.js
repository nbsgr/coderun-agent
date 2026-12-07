// ==========================================
// PENDING DIFF PATCHES IN-MEMORY STORE
// ==========================================

var _pendingPatches = {};

// Return the internal pending patches map
export function getPendingPatchMap() {
  return _pendingPatches;
}

// Retrieve a single pending patch by diffId
export function getPendingPatchById(diffId) {
  return _pendingPatches[diffId] || null;
}

// Save or replace a pending patch entry by diffId
export function setPendingPatch(diffId, patch) {
  _pendingPatches[diffId] = patch;
  return patch;
}

// Delete a pending patch entry by diffId
export function deletePendingPatch(diffId) {
  delete _pendingPatches[diffId];
}
