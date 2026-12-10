// ==========================================
// VS CODE GLOBAL STATE TOOL DATA PROTECTOR
// ==========================================

function isCompactedToolText(text) {
  var str = typeof text === 'string' ? text.trim() : '';
  if (!str) return false;
  if (str.indexOf('[... Tool output trimmed pre-flight') !== -1) return true;
  if (/^(?:✅|❌)\s+.+\s+(?:successfully|failed)\.?$/i.test(str)) return true;
  return false;
}

// Merge persisted result metadata (diffs, permissions, checkpoints, entries, media) safely
function mergeStoredResultFields(nextMsg, oldMsg) {
  var oldRes = (oldMsg && oldMsg.result && typeof oldMsg.result === 'object') ? oldMsg.result : null;
  var nextRes = (nextMsg && nextMsg.result && typeof nextMsg.result === 'object') ? nextMsg.result : null;

  if (!nextRes && oldRes) {
    nextMsg.result = Object.assign({}, oldRes);
    return;
  }
  if (!nextRes || !oldRes) return;

  var preservedKeys = [
    'diffSnapshot',
    'permissionRecord',
    'checkpoint_id',
    'entries',
    'matches',
    'results',
    'media',
    'mediaList',
    'stdout',
    'stderr',
    'output',
    'info',
    'symbols',
    'definitions',
    'references',
    'plan'
  ];
  for (var ki = 0; ki < preservedKeys.length; ki++) {
    var key = preservedKeys[ki];
    if (nextRes[key] === undefined && oldRes[key] !== undefined) {
      nextRes[key] = oldRes[key];
    }
  }
  if (isCompactedToolText(nextRes.content) && typeof oldRes.content === 'string' && !isCompactedToolText(oldRes.content) && oldRes.content.length > 0) {
    nextRes.content = oldRes.content;
  }
}

// Preserve rich saved tool outputs and diffs in VS Code globalState against compacted overwrites
// Find index offset in oldMsgs when an incoming partial/windowed array starts mid-conversation
function findIncomingWindowStartOffset(oldMsgs, incomingMsgs) {
  if (!Array.isArray(oldMsgs) || !Array.isArray(incomingMsgs) || incomingMsgs.length === 0) {
    return 0;
  }
  if (incomingMsgs.length >= oldMsgs.length) {
    return 0;
  }
  var firstInc = incomingMsgs[0];
  if (!firstInc || typeof firstInc !== 'object') {
    return 0;
  }
  if (typeof firstInc.seq === 'number' && firstInc.seq > 0) {
    for (var si = 0; si < oldMsgs.length; si++) {
      if (oldMsgs[si] && oldMsgs[si].seq === firstInc.seq) {
        return si;
      }
    }
  }
  if (typeof firstInc.msgId === 'string' && firstInc.msgId) {
    for (var mi = 0; mi < oldMsgs.length; mi++) {
      if (oldMsgs[mi] && oldMsgs[mi].msgId === firstInc.msgId) {
        return mi;
      }
    }
  }
  return 0;
}

export function preserveStoredConversationToolData(existingRawOrList, incomingRawOrList) {
  var wasString = typeof incomingRawOrList === 'string';
  var incomingList = incomingRawOrList;
  var existingList = existingRawOrList;

  if (wasString) {
    try {
      incomingList = JSON.parse(incomingRawOrList || '[]');
    } catch (parseInErr) {
      console.warn('[CHAT STORAGE] Failed parsing incoming payload:', parseInErr ? parseInErr.message : parseInErr);
      return incomingRawOrList;
    }
  }
  if (typeof existingRawOrList === 'string') {
    try {
      existingList = JSON.parse(existingRawOrList || '[]');
    } catch (parseOldErr) {
      console.warn('[CHAT STORAGE] Failed parsing existing globalState:', parseOldErr ? parseOldErr.message : parseOldErr);
      existingList = [];
    }
  }
  if (!Array.isArray(incomingList)) return incomingRawOrList;
  if (!Array.isArray(existingList) || existingList.length === 0) {
    return wasString ? JSON.stringify(incomingList) : incomingList;
  }

  var existingById = {};
  for (var ei = 0; ei < existingList.length; ei++) {
    var eConv = existingList[ei];
    if (eConv && eConv.id) {
      existingById[eConv.id] = eConv;
    }
  }

  var protectedList = [];
  for (var ci = 0; ci < incomingList.length; ci++) {
    var conv = incomingList[ci];
    if (!conv || typeof conv !== 'object' || !conv.id || !existingById[conv.id] || !Array.isArray(conv.messages)) {
      protectedList.push(conv);
      continue;
    }

    var oldConv = existingById[conv.id];
    var oldMsgs = Array.isArray(oldConv.messages) ? oldConv.messages : [];
    if (conv.isWindowed === true && conv.messages.length === 0 && oldMsgs.length > 0) {
      protectedList.push(Object.assign({}, conv, { messages: oldMsgs.slice() }));
      continue;
    }

    var windowOffset = findIncomingWindowStartOffset(oldMsgs, conv.messages);
    if (windowOffset === 0 && conv.isWindowed === true && typeof conv.windowStartIndex === 'number' && conv.windowStartIndex > 0 && conv.windowStartIndex < oldMsgs.length) {
      windowOffset = Math.floor(conv.windowStartIndex);
    }

    var oldToolById = {};
    for (var omi = 0; omi < oldMsgs.length; omi++) {
      var om = oldMsgs[omi];
      if (om && om.role === 'tool' && om.tool_call_id) {
        oldToolById[om.tool_call_id] = om;
      }
    }

    var nextMessages = [];
    for (var mi = 0; mi < conv.messages.length; mi++) {
      var msg = conv.messages[mi];
      var alignedIdx = windowOffset + mi;
      if (!msg || typeof msg !== 'object') {
        nextMessages.push(msg);
        continue;
      }

      if (msg.role === 'assistant') {
        var oldAsst = (oldMsgs[alignedIdx] && oldMsgs[alignedIdx].role === 'assistant') ? oldMsgs[alignedIdx] : null;
        if (!oldAsst && Array.isArray(msg.tool_calls) && msg.tool_calls[0] && msg.tool_calls[0].id) {
          for (var oa = 0; oa < oldMsgs.length; oa++) {
            var candOa = oldMsgs[oa];
            if (candOa && candOa.role === 'assistant' && Array.isArray(candOa.tool_calls)) {
              for (var ot = 0; ot < candOa.tool_calls.length; ot++) {
                if (candOa.tool_calls[ot] && candOa.tool_calls[ot].id === msg.tool_calls[0].id) {
                  oldAsst = candOa;
                  break;
                }
              }
            }
            if (oldAsst) break;
          }
        }
        if (oldAsst) {
          var nextAsst = Object.assign({}, msg);
          if (!nextAsst.thinking && oldAsst.thinking) nextAsst.thinking = oldAsst.thinking;
          if (!nextAsst.reasoning_content && oldAsst.reasoning_content) nextAsst.reasoning_content = oldAsst.reasoning_content;
          if (!nextAsst.thought && oldAsst.thought) nextAsst.thought = oldAsst.thought;
          if ((!nextAsst.content || nextAsst.content === '(No response)') && oldAsst.content) nextAsst.content = oldAsst.content;
          if ((!Array.isArray(nextAsst.tool_calls) || nextAsst.tool_calls.length === 0) && Array.isArray(oldAsst.tool_calls) && oldAsst.tool_calls.length > 0) {
            nextAsst.tool_calls = oldAsst.tool_calls;
          }
          if (typeof oldAsst.seq === 'number' && Number.isFinite(oldAsst.seq) && typeof nextAsst.seq !== 'number') {
            nextAsst.seq = oldAsst.seq;
          }
          if (!nextAsst.msgId && oldAsst.msgId) {
            nextAsst.msgId = oldAsst.msgId;
          }
          nextMessages.push(nextAsst);
        } else {
          nextMessages.push(msg);
        }
        continue;
      }

      if (msg.role !== 'tool') {
        nextMessages.push(msg);
        continue;
      }

      var oldTool = (msg.tool_call_id && oldToolById[msg.tool_call_id]) ||
        (oldMsgs[alignedIdx] && oldMsgs[alignedIdx].role === 'tool' ? oldMsgs[alignedIdx] : null);
      if (!oldTool) {
        nextMessages.push(msg);
        continue;
      }

      var nextMsg = Object.assign({}, msg);
      if (!nextMsg.tool_name && oldTool.tool_name) {
        nextMsg.tool_name = oldTool.tool_name;
      }
      if (!nextMsg.media && oldTool.media) {
        nextMsg.media = Object.assign({}, oldTool.media);
      }
      if (!nextMsg.mediaList && Array.isArray(oldTool.mediaList)) {
        nextMsg.mediaList = oldTool.mediaList.slice();
      }
      var oldRichContent = typeof oldTool.content === 'string' && oldTool.content.length > 0 && !isCompactedToolText(oldTool.content);
      if (oldRichContent && (nextMsg._isHistoricalCompactedStub || isCompactedToolText(nextMsg.content) || !nextMsg.content)) {
        nextMsg.content = oldTool.content;
      }
      delete nextMsg._isHistoricalCompactedStub;
      mergeStoredResultFields(nextMsg, oldTool);
      nextMessages.push(nextMsg);
    }

    // Never allow a windowed tail payload to erase earlier stored prefix messages [0 .. windowOffset - 1]
    if (windowOffset > 0 && oldMsgs.length > windowOffset) {
      nextMessages = oldMsgs.slice(0, windowOffset).concat(nextMessages);
    }

    // Preserve trailing stored messages when a partial save omits them at matching prefix positions
    if (windowOffset === 0 && nextMessages.length > 0 && nextMessages.length < oldMsgs.length) {
      var prefixRolesMatch = true;
      for (var pri = 0; pri < nextMessages.length; pri++) {
        if (!nextMessages[pri] || !oldMsgs[pri] || nextMessages[pri].role !== oldMsgs[pri].role) {
          prefixRolesMatch = false;
          break;
        }
      }
      if (prefixRolesMatch) {
        for (var ti = nextMessages.length; ti < oldMsgs.length; ti++) {
          nextMessages.push(oldMsgs[ti]);
        }
      }
    }

    protectedList.push(Object.assign({}, conv, { messages: nextMessages }));
  }

  return wasString ? JSON.stringify(protectedList) : protectedList;
}
