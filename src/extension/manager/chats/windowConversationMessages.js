// windowConversationMessages.js
// Slices large conversations at safe user-turn boundaries for lightweight Webview rendering and backward paging.
// Pure functions, traditional function declarations only.

// ==========================================
// CONVERSATION TURN-BOUNDARY WINDOWING
// ==========================================

export var DEFAULT_WINDOW_USER_TURNS = 20;
export var DEFAULT_MIN_MESSAGES_TO_WINDOW = 80;
export var WINDOW_RUNTIME_KEYS = ['isWindowed', 'hasMoreOlder', 'windowStartIndex', 'windowStartSeq', 'totalMessageCount'];

// Identify genuine user turn boundaries so assistant(tool_calls) and role:tool pairs never split
function isSafeUserTurnBoundary(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'user') return false;
  if (msg.kind === 'notice' || msg.kind === 'checkpoint') return false;
  if (msg.isSystemFeedback === true || msg._isCompactedCheckpoint === true) return false;
  var text = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (text.indexOf('[SYSTEM RUNTIME NOTICE:') === 0) return false;
  return true;
}

// Collect ascending indices of safe user-turn boundaries up to exclusiveEnd
function collectSafeTurnStartIndices(messages, exclusiveEnd) {
  var limit = Math.min(Array.isArray(messages) ? messages.length : 0, exclusiveEnd);
  var turnStarts = [];
  for (var i = 0; i < limit; i++) {
    if (isSafeUserTurnBoundary(messages[i])) {
      turnStarts.push(i);
    }
  }
  return turnStarts;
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

// Slice only the trailing N user turns for initial Webview load while reporting full count metadata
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
  var tailTurns = (typeof o.tailUserTurns === 'number' && o.tailUserTurns >= 1)
    ? Math.floor(o.tailUserTurns)
    : DEFAULT_WINDOW_USER_TURNS;

  var shouldEvaluateWindow = Boolean(o.forceWindow || totalCount > minMessages);
  var sliceStartIdx = 0;
  if (shouldEvaluateWindow && totalCount > 0) {
    var turnStarts = collectSafeTurnStartIndices(msgs, totalCount);
    if (turnStarts.length > tailTurns) {
      sliceStartIdx = turnStarts[turnStarts.length - tailTurns];
    }
  }

  var isWindowed = sliceStartIdx > 0;
  var startSeq = (msgs[sliceStartIdx] && typeof msgs[sliceStartIdx].seq === 'number')
    ? msgs[sliceStartIdx].seq
    : 0;

  return Object.assign({}, conv, {
    messages: isWindowed ? msgs.slice(sliceStartIdx) : msgs.slice(),
    isWindowed: isWindowed,
    hasMoreOlder: isWindowed,
    windowStartIndex: sliceStartIdx,
    windowStartSeq: startSeq,
    totalMessageCount: totalCount
  });
}

// Extract the preceding N user turns immediately before the loaded window without overlapping messages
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
    var maxTurns = (typeof o.maxTurns === 'number' && o.maxTurns >= 1)
      ? Math.floor(o.maxTurns)
      : DEFAULT_WINDOW_USER_TURNS;
    var earlierTurns = collectSafeTurnStartIndices(msgs, anchorIdx);
    if (earlierTurns.length > maxTurns) {
      newStartIdx = earlierTurns[earlierTurns.length - maxTurns];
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
