// ==========================================
// WINDOW ANCHOR RESOLUTION FOR NON-MONOTONIC SEQ ARRAYS
// ==========================================

function readItemSeq(item) {
  if (!item || typeof item !== 'object') return 0;
  var raw = typeof item.seq === 'number' ? item.seq : item.s;
  return (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) ? Math.floor(raw) : 0;
}

// Resolve start index of currently mounted window before loading older entries cleanly even with out-of-order seqs
export function resolveWindowOlderAnchorIndex(items, beforeSeq, fallbackStartIndex) {
  var len = Array.isArray(items) ? items.length : 0;
  if (len === 0) return 0;

  var targetSeq = (typeof beforeSeq === 'number' && Number.isFinite(beforeSeq) && beforeSeq > 0)
    ? Math.floor(beforeSeq)
    : 0;
  var hasFallbackIdx = (typeof fallbackStartIndex === 'number' && Number.isFinite(fallbackStartIndex) && fallbackStartIndex >= 0 && fallbackStartIndex <= len);
  var idxHint = hasFallbackIdx ? Math.floor(fallbackStartIndex) : -1;

  if (idxHint >= 0 && idxHint < len && (targetSeq === 0 || readItemSeq(items[idxHint]) === targetSeq)) {
    return idxHint;
  }
  if (targetSeq > 0) {
    for (var i = len - 1; i >= 0; i--) {
      if (readItemSeq(items[i]) === targetSeq) {
        return i;
      }
    }
  }
  if (idxHint >= 0) {
    return idxHint;
  }
  if (targetSeq > 0) {
    for (var j = 0; j < len; j++) {
      if (readItemSeq(items[j]) >= targetSeq) {
        return j;
      }
    }
  }
  return len;
}

// Resolve exclusive end index of currently mounted window before loading newer entries cleanly even with out-of-order seqs
export function resolveWindowNewerAnchorEndExclusive(items, afterSeq, fallbackEndIndex) {
  var len = Array.isArray(items) ? items.length : 0;
  if (len === 0) return 0;

  var targetSeq = (typeof afterSeq === 'number' && Number.isFinite(afterSeq) && afterSeq > 0)
    ? Math.floor(afterSeq)
    : 0;
  var hasFallbackIdx = (typeof fallbackEndIndex === 'number' && Number.isFinite(fallbackEndIndex) && fallbackEndIndex >= 0 && fallbackEndIndex < len);
  var idxHint = hasFallbackIdx ? Math.floor(fallbackEndIndex) : -1;

  if (idxHint >= 0 && (targetSeq === 0 || readItemSeq(items[idxHint]) === targetSeq)) {
    return Math.min(len, idxHint + 1);
  }
  if (targetSeq > 0) {
    for (var i = len - 1; i >= 0; i--) {
      if (readItemSeq(items[i]) === targetSeq) {
        return Math.min(len, i + 1);
      }
    }
  }
  if (idxHint >= 0) {
    return Math.min(len, idxHint + 1);
  }
  if (targetSeq > 0) {
    for (var j = 0; j < len; j++) {
      if (readItemSeq(items[j]) > targetSeq) {
        return j;
      }
    }
    return len;
  }
  return 0;
}
