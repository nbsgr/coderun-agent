// windowConversationMessages.js
// Slices large conversations at safe user-turn boundaries for lightweight Webview rendering and backward paging.
// Pure functions, traditional function declarations only.

// ==========================================
// CONVERSATION TURN-BOUNDARY WINDOWING
// ==========================================

export var DEFAULT_WINDOW_USER_TURNS = 20;
export var DEFAULT_MIN_MESSAGES_TO_WINDOW = 60;
export var DEFAULT_DIRECT_LOAD_MAX_BYTES = 4194304; // 4 MB
export var DEFAULT_SLIDING_TAIL_STEPS = 36;
export var DEFAULT_SLIDING_CHUNK_STEPS = 18;
export var WINDOW_RUNTIME_KEYS = [
  'isWindowed',
  'hasMoreOlder',
  'hasMoreNewer',
  'windowStartIndex',
  'windowStartSeq',
  'windowEndIndex',
  'windowEndSeq',
  'totalMessageCount'
];

// Identify genuine user turn boundaries so assistant(tool_calls) and role:tool pairs never split
function isSafeUserTurnBoundary(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'user') return false;
  if (msg.kind === 'notice' || msg.kind === 'checkpoint') return false;
  if (msg.isSystemFeedback === true || msg._isCompactedCheckpoint === true) return false;
  var text = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (text.indexOf('[SYSTEM RUNTIME NOTICE:') === 0) return false;
  return true;
}

// Identify safe slice boundaries (genuine user turn OR assistant step) so tool_calls + tool pairs stay intact
function isSafeStepBoundary(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.role === 'assistant') return true;
  return isSafeUserTurnBoundary(msg);
}

// Collect ascending indices of safe user-turn or step boundaries up to exclusiveEnd
function collectSafeTurnStartIndices(messages, exclusiveEnd, allowStepSlice) {
  var limit = Math.min(Array.isArray(messages) ? messages.length : 0, exclusiveEnd);
  var starts = [];
  for (var i = 0; i < limit; i++) {
    if (allowStepSlice ? isSafeStepBoundary(messages[i]) : isSafeUserTurnBoundary(messages[i])) {
      starts.push(i);
    }
  }
  return starts;
}

function estimateMessagesSerializedBytes(messages, stopAtBytes) {
  var total = 0;
  if (!Array.isArray(messages)) return 0;
  for (var i = 0; i < messages.length; i++) {
    try {
      total += JSON.stringify(messages[i]).length + 1;
    } catch (serErr) {
      total += 256;
    }
    if (stopAtBytes > 0 && total > stopAtBytes) {
      return total;
    }
  }
  return total;
}

// Return a shallow copy of conversation omitting transient Webview viewport metadata before persistence
export function stripWindowingRuntimeFields(conv) {
  if (!conv || typeof conv !== 'object') return conv;
  var hasRuntimeKey = false;
  for (var i = 0; i < WINDOW_RUNTIME_KEYS.length; i++) {
    if (Object.prototype.hasOwnProperty.call(conv, WINDOW_RUNTIME_KEYS[i])) {
      hasRuntimeKey = true;
      break;
    }
  }
  if (!hasRuntimeKey) return conv;
  var clean = Object.assign({}, conv);
  for (var j = 0; j < WINDOW_RUNTIME_KEYS.length; j++) {
    delete clean[WINDOW_RUNTIME_KEYS[j]];
  }
  return clean;
}

// Slice only the trailing window for lightweight Webview load while reporting bidirectional bounds
export function windowConversationMessages(conv, opts) {
  if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) {
    return conv;
  }
  var o = opts || {};
  var msgs = conv.messages;
  var totalCount = msgs.length;
  var minMessages = (typeof o.minMessagesToWindow === 'number' && o.minMessagesToWindow >= 0)
    ? o.minMessagesToWindow
    : DEFAULT_MIN_MESSAGES_TO_WINDOW;
  var maxDirectBytes = (typeof o.maxDirectBytes === 'number' && o.maxDirectBytes >= 0)
    ? o.maxDirectBytes
    : DEFAULT_DIRECT_LOAD_MAX_BYTES;
  var allowStepSlice = Boolean(o.allowStepSlice || (typeof o.tailSteps === 'number' && o.tailSteps >= 1));
  var tailTurns = (typeof o.tailUserTurns === 'number' && o.tailUserTurns >= 1)
    ? Math.floor(o.tailUserTurns)
    : DEFAULT_WINDOW_USER_TURNS;
  var tailSteps = (typeof o.tailSteps === 'number' && o.tailSteps >= 1)
    ? Math.floor(o.tailSteps)
    : DEFAULT_SLIDING_TAIL_STEPS;

  var overByteLimit = maxDirectBytes > 0 && estimateMessagesSerializedBytes(msgs, maxDirectBytes) > maxDirectBytes;
  var shouldEvaluateWindow = Boolean(o.forceWindow || totalCount > minMessages || overByteLimit);
  var sliceStartIdx = 0;

  if (shouldEvaluateWindow && totalCount > 0) {
    if (allowStepSlice) {
      var stepStarts = collectSafeTurnStartIndices(msgs, totalCount, true);
      var msgGoalStart = Math.max(0, totalCount - tailSteps);
      for (var si = 0; si < stepStarts.length; si++) {
        if (stepStarts[si] >= msgGoalStart) {
          sliceStartIdx = stepStarts[si];
          break;
        }
      }
      if (sliceStartIdx === 0 && stepStarts.length > 1 && totalCount > tailSteps) {
        sliceStartIdx = stepStarts[stepStarts.length - 1];
      }
      // Enforce raw tail byte ceiling (<= 4 MB direct cap when triggered by bytes, else <= 6 MB steady window) cleanly on step boundary
      var steadyCapBytes = (typeof o.steadyWindowMaxBytes === 'number' && o.steadyWindowMaxBytes > 0)
        ? o.steadyWindowMaxBytes
        : (typeof o.maxWindowBytes === 'number' && o.maxWindowBytes > 0 ? o.maxWindowBytes : 6291456);
      if (overByteLimit && maxDirectBytes > 0 && steadyCapBytes > maxDirectBytes) {
        steadyCapBytes = maxDirectBytes;
      }
      while (sliceStartIdx < totalCount - 1) {
        var curTailBytes = estimateMessagesSerializedBytes(msgs.slice(sliceStartIdx), steadyCapBytes);
        if (curTailBytes <= steadyCapBytes) break;
        var advanced = false;
        for (var ai = 0; ai < stepStarts.length; ai++) {
          if (stepStarts[ai] > sliceStartIdx && stepStarts[ai] < totalCount) {
            sliceStartIdx = stepStarts[ai];
            advanced = true;
            break;
          }
        }
        if (!advanced) break;
      }
    } else {
      var turnStarts = collectSafeTurnStartIndices(msgs, totalCount, false);
      if (turnStarts.length > tailTurns) {
        sliceStartIdx = turnStarts[turnStarts.length - tailTurns];
      }
    }
  }

  var isWindowed = sliceStartIdx > 0;
  var startSeq = (msgs[sliceStartIdx] && typeof msgs[sliceStartIdx].seq === 'number')
    ? msgs[sliceStartIdx].seq
    : 0;
  var lastIdx = totalCount > 0 ? totalCount - 1 : 0;
  var endSeq = (msgs[lastIdx] && typeof msgs[lastIdx].seq === 'number')
    ? msgs[lastIdx].seq
    : 0;

  return Object.assign({}, conv, {
    messages: isWindowed ? msgs.slice(sliceStartIdx) : msgs.slice(),
    isWindowed: isWindowed,
    hasMoreOlder: isWindowed,
    hasMoreNewer: false,
    windowStartIndex: sliceStartIdx,
    windowStartSeq: startSeq,
    windowEndIndex: lastIdx,
    windowEndSeq: endSeq,
    totalMessageCount: totalCount
  });
}

// Extract the preceding chunk immediately before the loaded window at a safe turn/step boundary
export function extractOlderConversationWindow(conv, opts) {
  var o = opts || {};
  var msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  var totalCount = msgs.length;
  if (totalCount === 0) {
    return {
      olderMessages: [],
      windowStartIndex: 0,
      windowStartSeq: 0,
      hasMoreOlder: false,
      totalMessageCount: 0
    };
  }

  var anchorIdx = totalCount;
  var beforeSeq = Number(o.beforeSeq) || 0;
  if (beforeSeq > 0) {
    var foundBySeq = -1;
    for (var i = 0; i < totalCount; i++) {
      var m = msgs[i];
      if (m && typeof m.seq === 'number' && m.seq >= beforeSeq) {
        foundBySeq = i;
        break;
      }
    }
    if (foundBySeq !== -1) {
      anchorIdx = foundBySeq;
    } else if (typeof o.windowStartIndex === 'number' && o.windowStartIndex >= 0 && o.windowStartIndex <= totalCount) {
      anchorIdx = o.windowStartIndex;
    }
  } else if (typeof o.windowStartIndex === 'number' && o.windowStartIndex >= 0 && o.windowStartIndex <= totalCount) {
    anchorIdx = o.windowStartIndex;
  }

  if (anchorIdx <= 0) {
    var topSeq = (msgs[0] && typeof msgs[0].seq === 'number') ? msgs[0].seq : 0;
    return {
      olderMessages: [],
      windowStartIndex: 0,
      windowStartSeq: topSeq,
      hasMoreOlder: false,
      totalMessageCount: totalCount
    };
  }

  var newStartIdx = 0;
  if (!o.loadAll) {
    var useSteps = Boolean(o.allowStepSlice || (typeof o.maxSteps === 'number' && o.maxSteps >= 1));
    if (useSteps) {
      var maxSteps = (typeof o.maxSteps === 'number' && o.maxSteps >= 1) ? Math.floor(o.maxSteps) : DEFAULT_SLIDING_CHUNK_STEPS;
      var stepStarts = collectSafeTurnStartIndices(msgs, anchorIdx, true);
      var goalIdx = Math.max(0, anchorIdx - maxSteps);
      if (goalIdx > 0) {
        for (var si = stepStarts.length - 1; si >= 0; si--) {
          if (stepStarts[si] <= goalIdx) {
            newStartIdx = stepStarts[si];
            break;
          }
        }
      }
    } else {
      var maxTurns = (typeof o.maxTurns === 'number' && o.maxTurns >= 1)
        ? Math.floor(o.maxTurns)
        : DEFAULT_WINDOW_USER_TURNS;
      var earlierTurns = collectSafeTurnStartIndices(msgs, anchorIdx, false);
      if (earlierTurns.length > maxTurns) {
        newStartIdx = earlierTurns[earlierTurns.length - maxTurns];
      }
    }
  }

  var nextStartSeq = (msgs[newStartIdx] && typeof msgs[newStartIdx].seq === 'number')
    ? msgs[newStartIdx].seq
    : 0;

  return {
    olderMessages: msgs.slice(newStartIdx, anchorIdx),
    windowStartIndex: newStartIdx,
    windowStartSeq: nextStartSeq,
    hasMoreOlder: newStartIdx > 0,
    totalMessageCount: totalCount
  };
}

// Extract the next chunk forward (afterSeq) or jump directly back to the newest trailing window
export function extractNewerConversationWindow(conv, opts) {
  var o = opts || {};
  var msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  var totalCount = msgs.length;
  if (totalCount === 0) {
    return {
      newerMessages: [],
      windowStartIndex: 0,
      windowStartSeq: 0,
      windowEndIndex: 0,
      windowEndSeq: 0,
      hasMoreOlder: false,
      hasMoreNewer: false,
      totalMessageCount: 0,
      jumpToLatest: Boolean(o.jumpToLatest)
    };
  }

  if (o.jumpToLatest) {
    var winConv = windowConversationMessages(conv, Object.assign({ allowStepSlice: true }, o));
    return {
      newerMessages: winConv.messages,
      windowStartIndex: winConv.windowStartIndex || 0,
      windowStartSeq: winConv.windowStartSeq || 0,
      windowEndIndex: totalCount - 1,
      windowEndSeq: winConv.windowEndSeq || 0,
      hasMoreOlder: Boolean(winConv.hasMoreOlder),
      hasMoreNewer: false,
      totalMessageCount: totalCount,
      jumpToLatest: true
    };
  }

  var anchorEndExclusive = 0;
  var afterSeq = Number(o.afterSeq) || 0;
  if (afterSeq > 0) {
    anchorEndExclusive = totalCount;
    for (var i = 0; i < totalCount; i++) {
      var m = msgs[i];
      if (m && typeof m.seq === 'number' && m.seq > afterSeq) {
        anchorEndExclusive = i;
        break;
      }
    }
  } else if (typeof o.windowEndIndex === 'number' && o.windowEndIndex >= 0) {
    anchorEndExclusive = Math.min(totalCount, Math.floor(o.windowEndIndex) + 1);
  }

  if (anchorEndExclusive >= totalCount) {
    var tailSeq = (msgs[totalCount - 1] && typeof msgs[totalCount - 1].seq === 'number') ? msgs[totalCount - 1].seq : 0;
    return {
      newerMessages: [],
      windowEndIndex: totalCount - 1,
      windowEndSeq: tailSeq,
      hasMoreNewer: false,
      totalMessageCount: totalCount,
      jumpToLatest: false
    };
  }

  var maxSteps = (typeof o.maxSteps === 'number' && o.maxSteps >= 1) ? Math.floor(o.maxSteps) : DEFAULT_SLIDING_CHUNK_STEPS;
  var nextEndExclusive = Math.min(totalCount, anchorEndExclusive + maxSteps);
  if (nextEndExclusive < totalCount) {
    // Extend slightly to next safe boundary so we never break an assistant(tool_calls) + tool pair
    while (nextEndExclusive < totalCount && msgs[nextEndExclusive] && !isSafeStepBoundary(msgs[nextEndExclusive])) {
      nextEndExclusive++;
    }
  }

  var lastIdx = nextEndExclusive - 1;
  var nextEndSeq = (msgs[lastIdx] && typeof msgs[lastIdx].seq === 'number') ? msgs[lastIdx].seq : 0;
  return {
    newerMessages: msgs.slice(anchorEndExclusive, nextEndExclusive),
    windowEndIndex: lastIdx,
    windowEndSeq: nextEndSeq,
    hasMoreNewer: nextEndExclusive < totalCount,
    totalMessageCount: totalCount,
    jumpToLatest: false
  };
}
