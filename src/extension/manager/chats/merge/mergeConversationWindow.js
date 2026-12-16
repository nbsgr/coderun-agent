// ==========================================
// WINDOWED CONVERSATION MESSAGE MERGER
// ==========================================
// Merges incoming partial or full conversation message arrays while preserving unloaded prefixes and suffixes.

function hasMatchingPrefixRoles(mergedSegment, oldMsgs, windowOffset) {
  if (!Array.isArray(mergedSegment) || !Array.isArray(oldMsgs) || mergedSegment.length === 0) {
    return false;
  }
  for (var i = 0; i < mergedSegment.length; i++) {
    var inc = mergedSegment[i];
    var oldItem = oldMsgs[windowOffset + i];
    if (!inc || !oldItem || inc.role !== oldItem.role) {
      return false;
    }
  }
  return true;
}

function hasAnchoredWindowBoundary(mergedSegment, oldMsgs, windowOffset) {
  if (!Array.isArray(mergedSegment) || mergedSegment.length === 0) {
    return false;
  }
  var lastIdx = windowOffset + mergedSegment.length - 1;
  var lastMerged = mergedSegment[mergedSegment.length - 1];
  var oldBoundary = oldMsgs[lastIdx];
  if (!lastMerged || !oldBoundary) {
    return false;
  }
  if (typeof lastMerged.seq === 'number' && lastMerged.seq > 0 && oldBoundary.seq === lastMerged.seq) {
    return true;
  }
  if (typeof lastMerged.msgId === 'string' && lastMerged.msgId && oldBoundary.msgId === lastMerged.msgId) {
    return true;
  }
  return false;
}

// Combine unloaded prefix, merged incoming window slice, and unloaded trailing suffix safely.
export function mergeConversationWindow(oldMsgs, incomingConv, windowOffset, mergedSlice) {
  if (!Array.isArray(oldMsgs) || oldMsgs.length === 0) {
    return Array.isArray(mergedSlice) ? mergedSlice.slice() : [];
  }
  var safeOffset = (typeof windowOffset === 'number' && windowOffset > 0 && windowOffset < oldMsgs.length)
    ? Math.floor(windowOffset)
    : 0;
  var slice = Array.isArray(mergedSlice) ? mergedSlice.slice() : [];
  var prefix = safeOffset > 0 ? oldMsgs.slice(0, safeOffset) : [];
  var combined = prefix.concat(slice);

  var tailStart = safeOffset + slice.length;
  if (slice.length > 0 && tailStart < oldMsgs.length) {
    var isExplicitWindow = Boolean(
      safeOffset > 0 ||
      (incomingConv && (incomingConv.isWindowed === true || incomingConv.hasMoreNewer === true))
    );
    var rolesAligned = hasMatchingPrefixRoles(slice, oldMsgs, safeOffset);
    var boundaryMatched = hasAnchoredWindowBoundary(slice, oldMsgs, safeOffset);
    if (isExplicitWindow || rolesAligned || boundaryMatched) {
      for (var ti = tailStart; ti < oldMsgs.length; ti++) {
        combined.push(oldMsgs[ti]);
      }
    }
  }

  return combined;
}
