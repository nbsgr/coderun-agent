// ==========================================
// CONVERSATION GROUP TOOL CALL PAIRING HELPER
// ==========================================

// Pair assistant tool_calls with tool result messages inside a single group, supporting legacy duplicate IDs positionally
export function pairGroupToolResults(groupMessages) {
  var list = Array.isArray(groupMessages) ? groupMessages : [];
  var callSlots = [];
  var toolIndices = [];
  var matchedBySlot = {};
  var matchedByToolIndex = {};

  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg) continue;
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (var c = 0; c < msg.tool_calls.length; c++) {
        var tc = msg.tool_calls[c];
        if (!tc) continue;
        callSlots.push({ msgIndex: i, callIndex: c, callId: tc.id || '', call: tc });
      }
    } else if (msg.role === 'tool') {
      toolIndices.push(i);
    }
  }

  // Count duplicate occurrences of callIds in this group to detect ambiguous legacy IDs
  var callIdCounts = {};
  for (var si = 0; si < callSlots.length; si++) {
    var cid = callSlots[si].callId;
    if (cid) {
      callIdCounts[cid] = (callIdCounts[cid] || 0) + 1;
    }
  }

  // First pass: match unambiguous unique IDs in chronological group order
  var slotByUniqueId = {};
  for (var sIdx = 0; sIdx < callSlots.length; sIdx++) {
    var slotId = callSlots[sIdx].callId;
    if (slotId && callIdCounts[slotId] === 1) {
      slotByUniqueId[slotId] = sIdx;
    }
  }
  for (var ti = 0; ti < toolIndices.length; ti++) {
    var toolMsgIdx = toolIndices[ti];
    var toolMsg = list[toolMsgIdx];
    var tid = toolMsg && toolMsg.tool_call_id;
    if (tid && Object.prototype.hasOwnProperty.call(slotByUniqueId, tid)) {
      var targetSlotIdx = slotByUniqueId[tid];
      if (!Object.prototype.hasOwnProperty.call(matchedBySlot, targetSlotIdx)) {
        matchedBySlot[targetSlotIdx] = toolMsgIdx;
        matchedByToolIndex[toolMsgIdx] = targetSlotIdx;
      }
    }
  }

  // Second pass: pair remaining unmatched legacy duplicate calls and tool messages positionally
  var nextUnmatchedToolPtr = 0;
  for (var pSlot = 0; pSlot < callSlots.length; pSlot++) {
    if (Object.prototype.hasOwnProperty.call(matchedBySlot, pSlot)) continue;
    while (nextUnmatchedToolPtr < toolIndices.length && Object.prototype.hasOwnProperty.call(matchedByToolIndex, toolIndices[nextUnmatchedToolPtr])) {
      nextUnmatchedToolPtr++;
    }
    if (nextUnmatchedToolPtr >= toolIndices.length) break;
    var pairedToolIdx = toolIndices[nextUnmatchedToolPtr];
    matchedBySlot[pSlot] = pairedToolIdx;
    matchedByToolIndex[pairedToolIdx] = pSlot;
    nextUnmatchedToolPtr++;
  }

  var pairs = [];
  for (var k = 0; k < callSlots.length; k++) {
    var tIdx = Object.prototype.hasOwnProperty.call(matchedBySlot, k) ? matchedBySlot[k] : -1;
    var aIdx = callSlots[k].msgIndex;
    pairs.push({
      assistantMsgIndex: aIdx,
      assistantMsg: list[aIdx] || null,
      callIndex: callSlots[k].callIndex,
      callId: callSlots[k].callId,
      toolMsgIndex: tIdx,
      toolMsg: tIdx !== -1 ? list[tIdx] : null
    });
  }
  return pairs;
}
