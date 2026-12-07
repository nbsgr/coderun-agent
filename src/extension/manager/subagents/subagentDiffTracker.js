// subagentDiffTracker.js
// Synchronizes subagent diff approvals, rejections, and checkpoint restorations across live and persisted state.
// Pure functions, traditional function declarations only.

import * as ss from '../../repository/subagents/subagentStateStore.js';
import * as sr from './subagentRegistry.js';

// ==========================================
// SUBAGENT DIFF & CHECKPOINT STATUS SYNC
// ==========================================

export function updateSubagentDiffStatus(diffId, status) {
  if (!diffId) return;
  var normStatus = (status === 'accepted' || status === 'applied') ? 'approved' : status;
  var state = sr.getRegistryState();
  var ctx = sr.getStorageContext();

  for (var key in state.subagents) {
    var rec = state.subagents[key];
    if (rec && rec.diffs && Array.isArray(rec.diffs)) {
      for (var d = 0; d < rec.diffs.length; d++) {
        if (rec.diffs[d] && rec.diffs[d].id === diffId) {
          rec.diffs[d].status = normStatus;
          sr.persistRecord(rec);
        }
      }
    }
  }

  var pChanged = false;
  for (var pKey in state.persistedSubagents) {
    var pRec = state.persistedSubagents[pKey];
    if (pRec && pRec.diffs && Array.isArray(pRec.diffs)) {
      for (var pd = 0; pd < pRec.diffs.length; pd++) {
        if (pRec.diffs[pd] && pRec.diffs[pd].id === diffId) {
          pRec.diffs[pd].status = normStatus;
          pChanged = true;
        }
      }
    }
  }
  if (pChanged && ctx) {
    ss.writePersistedSubagents(ctx, state.persistedSubagents);
  }
}

export function markSubagentDiffUndone(filePath, checkpointId) {
  var normTarget = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  var state = sr.getRegistryState();
  var ctx = sr.getStorageContext();

  for (var key in state.subagents) {
    var rec = state.subagents[key];
    if (rec && rec.diffs && Array.isArray(rec.diffs)) {
      var changed = false;
      for (var d = 0; d < rec.diffs.length; d++) {
        var diff = rec.diffs[d];
        if (!diff) continue;
        var diffFile = String(diff.file_path || '').replace(/\\/g, '/').toLowerCase();
        var match = Boolean(
          (checkpointId && diff.checkpointId && diff.checkpointId === checkpointId) ||
          (normTarget && diffFile && (diffFile === normTarget || normTarget.endsWith(diffFile) || diffFile.endsWith(normTarget)))
        );
        if (match) {
          diff.undone = true;
          diff.restored = true;
          diff.status = 'restored';
          changed = true;
        }
      }
      if (changed) sr.persistRecord(rec);
    }
  }

  var pChanged = false;
  for (var pKey in state.persistedSubagents) {
    var pRec = state.persistedSubagents[pKey];
    if (pRec && pRec.diffs && Array.isArray(pRec.diffs)) {
      for (var pd = 0; pd < pRec.diffs.length; pd++) {
        var pDiff = pRec.diffs[pd];
        if (!pDiff) continue;
        var pDiffFile = String(pDiff.file_path || '').replace(/\\/g, '/').toLowerCase();
        var pMatch = Boolean(
          (checkpointId && pDiff.checkpointId && pDiff.checkpointId === checkpointId) ||
          (normTarget && pDiffFile && (pDiffFile === normTarget || normTarget.endsWith(pDiffFile) || pDiffFile.endsWith(normTarget)))
        );
        if (pMatch) {
          pDiff.undone = true;
          pDiff.restored = true;
          pDiff.status = 'restored';
          pChanged = true;
        }
      }
    }
  }
  if (pChanged && ctx) {
    ss.writePersistedSubagents(ctx, state.persistedSubagents);
  }
}
