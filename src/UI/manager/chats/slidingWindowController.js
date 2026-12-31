import * as hr from './historyRequests.js';
import * as pu from '../dashboard/pendingMutations.js';
// slidingWindowController.js
// Manages automatic bidirectional Reels-style scroll loading, zero-height boundaries, and far-end chunk eviction.
// Pure functions, traditional function declarations only.

// ==========================================
// REELS-STYLE SLIDING WINDOW CONTROLLER
// ==========================================

export var DEFAULT_ACTIVE_WINDOW_MAX_BYTES = 8388608; // 8 MB
export var DEFAULT_ACTIVE_WINDOW_MAX_MESSAGES = 60;
export var DEFAULT_STEADY_WINDOW_MAX_BYTES = 6039797; // ~5.75 MB
export var DEFAULT_STEADY_WINDOW_MAX_STEPS = 42;
export var DEFAULT_SLIDING_CHUNK_SIZE = 18;
export var SCROLL_SENTINEL_PX = 340;

function isSafeStepSliceStart(msg, prevMsg, allowAssistantSplit) {
  if (!msg || typeof msg !== 'object') return false;
  if (allowAssistantSplit && msg.role === 'assistant') {
    if (msg.tool_calls?.length && !msg.content?.trim?.() && !msg.thinking && !msg.reasoning_content &&
        !msg.reasoning && !msg.thought && !msg.thoughts && !msg.thinking_content && !msg.reasoning_text && !msg.reasoning_summary) return false;
    return !prevMsg || prevMsg.role !== 'user';
  }
  if (msg.role !== 'user') return false;
  if (msg.kind === 'notice' || msg.kind === 'checkpoint') return false;
  if (msg.isSystemFeedback === true || msg._isCompactedCheckpoint === true) return false;
  var txt = typeof msg.content === 'string' ? msg.content.trim() : '';
  return txt.indexOf('[SYSTEM RUNTIME NOTICE:') !== 0;
}

export function estimateMessageBytes(msg) {
  if (!msg || typeof msg !== 'object') return 64;
  try {
    return JSON.stringify(msg).length + 1;
  } catch (serErr) {
    return 256;
  }
}

export function computeMessagesSerializedBytes(messages) {
  var total = 0;
  if (!Array.isArray(messages)) return 0;
  for (var i = 0; i < messages.length; i++) {
    total += estimateMessageBytes(messages[i]);
  }
  return total;
}

// Partition a contiguous message array into measurable DOM chunks without splitting normal user+assistant turns
export function partitionMessagesIntoWindowChunks(messages, targetChunkSize) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  var sizeGoal = (typeof targetChunkSize === 'number' && targetChunkSize >= 4) ? Math.floor(targetChunkSize) : DEFAULT_SLIDING_CHUNK_SIZE;
  var assistantFallbackLimit = sizeGoal + 2;
  var chunks = [];
  var startIdx = 0;

  while (startIdx < messages.length) {
    var endExclusive = Math.min(messages.length, startIdx + sizeGoal);
    if (endExclusive < messages.length) {
      while (endExclusive < messages.length && messages[endExclusive]) {
        var allowAssistantSplit = (endExclusive - startIdx) >= assistantFallbackLimit;
        if (isSafeStepSliceStart(messages[endExclusive], messages[endExclusive - 1], allowAssistantSplit)) {
          break;
        }
        endExclusive++;
      }
    }
    var slice = messages.slice(startIdx, endExclusive);
    var firstM = slice[0];
    var lastM = slice[slice.length - 1];
    chunks.push({
      startIdx: startIdx,
      endIdx: endExclusive - 1,
      startSeq: (firstM && typeof firstM.seq === 'number') ? firstM.seq : 0,
      endSeq: (lastM && typeof lastM.seq === 'number') ? lastM.seq : 0,
      count: slice.length,
      bytes: computeMessagesSerializedBytes(slice),
      messages: slice
    });
    startIdx = endExclusive;
  }
  return chunks;
}

function allMessagesHavePersistedSeq(messages, startIdx, endIdx) {
  for (var i = startIdx; i <= endIdx; i++) {
    var m = messages[i];
    if (!m || typeof m.seq !== 'number' || !Number.isFinite(m.seq) || m.seq <= 0) {
      return false;
    }
  }
  return true;
}

// Pure planner deciding which persisted opposite-end chunks to evict when exceeding 8 MB or 60 steps
export function planWindowEviction(params) {
  var p = params || {};
  var msgs = Array.isArray(p.messages) ? p.messages : [];
  var chunkDescriptors = Array.isArray(p.chunks) ? p.chunks.slice() : partitionMessagesIntoWindowChunks(msgs, DEFAULT_SLIDING_CHUNK_SIZE);
  var evictFrom = p.evictFrom === 'bottom' ? 'bottom' : 'top';
  var maxMessages = (typeof p.maxMessages === 'number' && p.maxMessages >= 12) ? p.maxMessages : DEFAULT_ACTIVE_WINDOW_MAX_MESSAGES;
  var maxBytes = (typeof p.maxBytes === 'number' && p.maxBytes >= 65536) ? p.maxBytes : DEFAULT_ACTIVE_WINDOW_MAX_BYTES;
  var targetMessages = (typeof p.targetMessages === 'number' && p.targetMessages >= 8) ? p.targetMessages : DEFAULT_STEADY_WINDOW_MAX_STEPS;
  var targetBytes = (typeof p.targetBytes === 'number' && p.targetBytes >= 32768) ? p.targetBytes : DEFAULT_STEADY_WINDOW_MAX_BYTES;
  var isStreaming = Boolean(p.isStreaming);

  var currentCount = msgs.length;
  var currentBytes = (typeof p.currentBytes === 'number' && p.currentBytes >= 0) ? p.currentBytes : computeMessagesSerializedBytes(msgs);

  if (currentCount <= maxMessages && currentBytes <= maxBytes) {
    return {
      evicted: [],
      remainingMessages: msgs,
      remainingCount: currentCount,
      remainingBytes: currentBytes,
      trimmedHeadCount: 0,
      trimmedTailCount: 0
    };
  }

  var evicted = [];
  var startKeepChunkIdx = 0;
  var endKeepChunkIdx = chunkDescriptors.length - 1;

  while ((endKeepChunkIdx - startKeepChunkIdx + 1) > 2 && (currentCount > targetMessages || currentBytes > targetBytes)) {
    var candIdx = evictFrom === 'bottom' ? endKeepChunkIdx : startKeepChunkIdx;
    var cand = chunkDescriptors[candIdx];
    if (!cand || cand.protected) break;
    if (isStreaming && cand.el?.querySelector?.('.cr-tool-group[open][data-run-inspected]')) break;
    if (evictFrom === 'bottom' && isStreaming && candIdx === chunkDescriptors.length - 1) {
      break;
    }
    var candStartMsgIdx = 0;
    for (var ci = 0; ci < candIdx; ci++) {
      candStartMsgIdx += chunkDescriptors[ci].count;
    }
    var candEndMsgIdx = candStartMsgIdx + cand.count - 1;
    if (!allMessagesHavePersistedSeq(msgs, candStartMsgIdx, candEndMsgIdx)) {
      break;
    }

    evicted.push(cand);
    currentCount -= cand.count;
    currentBytes = Math.max(0, currentBytes - cand.bytes);
    if (evictFrom === 'bottom') {
      endKeepChunkIdx -= 1;
    } else {
      startKeepChunkIdx += 1;
    }
  }

  var trimmedHeadCount = 0;
  for (var h = 0; h < startKeepChunkIdx; h++) {
    trimmedHeadCount += chunkDescriptors[h].count;
  }
  var trimmedTailCount = 0;
  for (var t = endKeepChunkIdx + 1; t < chunkDescriptors.length; t++) {
    trimmedTailCount += chunkDescriptors[t].count;
  }

  return {
    evicted: evicted,
    remainingMessages: msgs.slice(trimmedHeadCount, msgs.length - trimmedTailCount),
    remainingCount: currentCount,
    remainingBytes: currentBytes,
    trimmedHeadCount: trimmedHeadCount,
    trimmedTailCount: trimmedTailCount
  };
}

// Resolve current storage budget limits from window/global state cleanly
export function getActiveStorageBudget() {
  var custom = (typeof window !== 'undefined' && window._coderunStorageBudget && typeof window._coderunStorageBudget === 'object')
    ? window._coderunStorageBudget
    : null;
  var maxBytes = (custom && Number(custom.activeWindowMaxBytes) >= 524288) ? Number(custom.activeWindowMaxBytes) : DEFAULT_ACTIVE_WINDOW_MAX_BYTES;
  var maxMsgs = (custom && Number(custom.activeWindowMaxMessages) >= 12) ? Number(custom.activeWindowMaxMessages) : DEFAULT_ACTIVE_WINDOW_MAX_MESSAGES;
  return {
    activeWindowMaxBytes: maxBytes,
    activeWindowMaxMessages: maxMsgs,
    steadyWindowMaxBytes: (custom && Number(custom.steadyWindowMaxBytes) >= 262144) ? Number(custom.steadyWindowMaxBytes) : Math.floor(maxBytes * 0.72),
    steadyWindowMaxSteps: (custom && Number(custom.steadyWindowMaxSteps) >= 8) ? Number(custom.steadyWindowMaxSteps) : Math.max(12, Math.floor(maxMsgs * 0.7)),
    webviewCacheMaxBytes: (custom && Number(custom.webviewCacheMaxBytes) >= 1048576) ? Number(custom.webviewCacheMaxBytes) : 10485760,
    maxInactiveCachedChats: (custom && Number(custom.maxInactiveCachedChats) >= 1) ? Number(custom.maxInactiveCachedChats) : 2
  };
}

function scrollBuffer(list) {
  return Math.max(SCROLL_SENTINEL_PX, (Number(list.clientHeight) || 0) * 1.5);
}

// Inspect scroll position against top/bottom spacer thresholds and return bidirectional fetch direction
export function evaluateSlidingWindowScrollAction(msgList, conv, winState) {
  if (!msgList || !conv) return null;
  var buffer = scrollBuffer(msgList);
  var scrollTop = Number(msgList.scrollTop) || 0;
  var clientHeight = Number(msgList.clientHeight) || 0;
  var scrollHeight = Number(msgList.scrollHeight) || 0;
  if (clientHeight <= 0 || scrollHeight <= 0) return null;

  var nearTop = Boolean(conv.hasMoreOlder && scrollTop <= buffer);
  var distFromBottom = scrollHeight - (scrollTop + clientHeight);
  var nearBottom = Boolean(conv.hasMoreNewer && distFromBottom <= buffer);

  if (nearTop && nearBottom && distFromBottom < scrollTop) nearTop = false;
  if (nearTop && !(winState && winState.pendingOlder)) {
    return 'older';
  }
  if (nearBottom && !(winState && winState.pendingNewer)) {
    return 'newer';
  }
  return null;
}

export function ensureSlidingWindowState(chatCtx) {
  if (!chatCtx) return null;
  if (!chatCtx._slidingWin) {
    chatCtx._slidingWin = {
      topSpacers: [],
      bottomSpacers: [],
      topSpacerHeightPx: 0,
      bottomSpacerHeightPx: 0,
      pendingOlder: false,
      pendingNewer: false,
      scrollRAF: null
    };
  }
  return chatCtx._slidingWin;
}

export function resetSlidingWindowState(chatCtx) {
  if (!chatCtx) return;
  chatCtx._slidingWin = {
    topSpacers: [],
    bottomSpacers: [],
    topSpacerHeightPx: 0,
    bottomSpacerHeightPx: 0,
    pendingOlder: false,
    pendingNewer: false,
    scrollRAF: null
  };
}

export function requestOlderWindowSlice(chatCtx) {
  var conv = chatCtx && chatCtx.conversation;
  var ws = ensureSlidingWindowState(chatCtx);
  if (!conv || !conv.id || !conv.hasMoreOlder || !ws || ws.pendingOlder) return false;
  if (typeof window === 'undefined' || !window.VSCODE_API) return false;

  return hr.requestHistory(chatCtx, ws, {
    type: 'requestOlderConversationTurns',
    conversationId: conv.id,
    beforeSeq: conv.windowStartSeq || 0,
    windowStartIndex: conv.windowStartIndex || 0,
    maxSteps: DEFAULT_SLIDING_CHUNK_SIZE,
    allowStepSlice: true
  });
}

export function requestNewerWindowSlice(chatCtx, jumpToLatest, resume) {
  var conv = chatCtx && chatCtx.conversation;
  var ws = ensureSlidingWindowState(chatCtx);
  if (!conv || !conv.id || (!conv.hasMoreNewer && !jumpToLatest) || !ws || (ws.pendingNewer && !jumpToLatest)) return false;
  if (typeof window === 'undefined' || !window.VSCODE_API) return false;

  return hr.requestHistory(chatCtx, ws, {
    type: 'requestNewerConversationTurns',
    conversationId: conv.id,
    afterSeq: conv.windowEndSeq || 0,
    windowEndIndex: typeof conv.windowEndIndex === 'number' ? conv.windowEndIndex : -1,
    maxSteps: DEFAULT_SLIDING_CHUNK_SIZE,
    jumpToLatest: Boolean(jumpToLatest)
  }, resume);
}

// Schedule a single rAF-throttled automatic scroll check for bidirectional Reels-style paging
export function handleSlidingWindowScroll(chatCtx) {
  var ws = ensureSlidingWindowState(chatCtx);
  var msgList = chatCtx && chatCtx.msgList;
  var conv = chatCtx && chatCtx.conversation;
  if (!ws || !msgList || !conv) return;

  // Never leave stale empty spacer heights visible when that side has no unloaded messages remaining
  if (ws.topSpacerHeightPx > 0 && !conv.hasMoreOlder) {
    ws.topSpacers = [];
    ws.topSpacerHeightPx = 0;
    var staleTopSpacer = msgList.querySelector('.cr-window-top-spacer');
    if (staleTopSpacer) staleTopSpacer.style.height = '0px';
  }
  if (ws.bottomSpacerHeightPx > 0 && !conv.hasMoreNewer) {
    ws.bottomSpacers = [];
    ws.bottomSpacerHeightPx = 0;
    var staleBotSpacer = msgList.querySelector('.cr-window-bottom-spacer');
    if (staleBotSpacer) staleBotSpacer.style.height = '0px';
  }

  if (!conv.hasMoreOlder && !conv.hasMoreNewer && !conv.isWindowed) return;
  if (msgList._programmaticScroll) return;

  function runCheck() {
    ws.scrollRAF = null;
    if (msgList._programmaticScroll || chatCtx._slidingWin !== ws || chatCtx.conversation !== conv) return;
    var action = evaluateSlidingWindowScrollAction(msgList, conv, ws);
    if (action === 'older') {
      requestOlderWindowSlice(chatCtx);
    } else if (action === 'newer') {
      requestNewerWindowSlice(chatCtx, false);
    }
  }

  if (ws.scrollRAF !== null) return;
  if (typeof requestAnimationFrame === 'function') {
    ws.scrollRAF = requestAnimationFrame(runCheck);
  } else {
    ws.scrollRAF = setTimeout(runCheck, 16);
  }
}

// Keep the scrollbar confined to rendered content. The sequence cursors track unloaded history.
export function applyDomWindowEvictionIfNeeded(chatCtx, evictFrom) {
  var conv = chatCtx && chatCtx.conversation;
  var msgList = chatCtx && chatCtx.msgList;
  var ws = ensureSlidingWindowState(chatCtx);
  if (!conv || !msgList || !ws || !Array.isArray(conv.messages)) return 0;

  var domChunks = msgList.querySelectorAll('.cr-window-chunk');
  if (!domChunks || domChunks.length <= 2) return 0;

  var chunkDescriptors = [];
  for (var i = 0; i < domChunks.length; i++) {
    var el = domChunks[i];
    chunkDescriptors.push({
      el: el,
      count: Number(el.dataset.chunkCount) || 0,
      bytes: Number(el.dataset.chunkBytes) || 0,
      startSeq: Number(el.dataset.chunkStartSeq) || 0,
      endSeq: Number(el.dataset.chunkEndSeq) || 0
    });
  }

  var budget = getActiveStorageBudget();
  if (pu.hasDraft(conv.id)) return 0;
  // A slow page can arrive after the reader has reversed direction.
  var viewport = msgList.getBoundingClientRect?.();
  if (viewport) {
    var bytes = 0;
    for (var chunk of chunkDescriptors) bytes += chunk.bytes;
    var margin = bytes <= budget.activeWindowMaxBytes ? scrollBuffer(msgList) : 0;
    for (var candidate of chunkDescriptors) {
      var box = candidate.el.getBoundingClientRect();
      candidate.protected = box.bottom > viewport.top - margin && box.top < viewport.bottom + margin;
    }
  }
  var plan = planWindowEviction({
    messages: conv.messages,
    chunks: chunkDescriptors,
    evictFrom: evictFrom,
    maxMessages: budget.activeWindowMaxMessages,
    maxBytes: budget.activeWindowMaxBytes,
    targetMessages: budget.steadyWindowMaxSteps,
    targetBytes: budget.steadyWindowMaxBytes,
    isStreaming: Boolean(chatCtx.S && chatCtx.S.isStreaming)
  });

  if (!plan.evicted || plan.evicted.length === 0) return 0;

  var prevScrollHeight = msgList.scrollHeight || 0;
  var prevScrollTop = msgList.scrollTop || 0;
  for (var ei = 0; ei < plan.evicted.length; ei++) {
    var evChunk = plan.evicted[ei];
    if (evChunk.el && evChunk.el.parentNode) {
      evChunk.el.parentNode.removeChild(evChunk.el);
    }
  }

  if (evictFrom === 'bottom') {
    conv.messages = plan.remainingMessages;
    conv.hasMoreNewer = true;
    conv.isWindowed = true;
    if (typeof conv.windowEndIndex === 'number') {
      conv.windowEndIndex = Math.max(0, conv.windowEndIndex - plan.trimmedTailCount);
    }
    var lastKept = conv.messages[conv.messages.length - 1];
    conv.windowEndSeq = (lastKept && typeof lastKept.seq === 'number') ? lastKept.seq : 0;
  } else {
    conv.messages = plan.remainingMessages;
    conv.hasMoreOlder = true;
    conv.isWindowed = true;
    conv.windowStartIndex = (Number(conv.windowStartIndex) || 0) + plan.trimmedHeadCount;
    var firstKept = conv.messages[0];
    conv.windowStartSeq = (firstKept && typeof firstKept.seq === 'number') ? firstKept.seq : 0;
    msgList.scrollTop = Math.max(0, prevScrollTop + ((msgList.scrollHeight || 0) - prevScrollHeight));
  }

  return plan.evicted.length;
}
