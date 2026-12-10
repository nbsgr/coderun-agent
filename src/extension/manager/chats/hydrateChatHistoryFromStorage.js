// ==========================================
// HOST CHAT HISTORY STORAGE HYDRATOR
// ==========================================

import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as ps from './preserveStoredConversations.js';

// Locate where a windowed UI history tail aligns inside full stored messages (0 if full prefix)
function findWindowTailAlignmentOffset(storedMsgs, rawHistory) {
  if (!Array.isArray(storedMsgs) || !Array.isArray(rawHistory) || rawHistory.length === 0) {
    return 0;
  }
  if (storedMsgs.length <= rawHistory.length) {
    return 0;
  }
  var firstIncoming = rawHistory[0];
  if (!firstIncoming || typeof firstIncoming !== 'object') {
    return 0;
  }

  if (typeof firstIncoming.seq === 'number' && firstIncoming.seq > 0) {
    for (var si = 0; si < storedMsgs.length; si++) {
      if (storedMsgs[si] && storedMsgs[si].seq === firstIncoming.seq) {
        return si;
      }
    }
  }
  if (typeof firstIncoming.msgId === 'string' && firstIncoming.msgId) {
    for (var mi = 0; mi < storedMsgs.length; mi++) {
      if (storedMsgs[mi] && storedMsgs[mi].msgId === firstIncoming.msgId) {
        return mi;
      }
    }
  }

  // Fallback for pre-seq histories when Webview sent a shorter suffix starting at a later user turn
  var firstStored = storedMsgs[0];
  if (firstStored && firstStored.content !== firstIncoming.content && firstIncoming.role === 'user') {
    for (var bi = storedMsgs.length - 1; bi >= 1; bi--) {
      var cand = storedMsgs[bi];
      if (cand && cand.role === 'user' && cand.content === firstIncoming.content) {
        return bi;
      }
    }
  }
  return 0;
}

// Merge a single authoritative stored conversation onto outgoing history safely
function applyStoredConversationToHistory(targetConv, conversationId, rawHistory) {
  if (!targetConv || !Array.isArray(targetConv.messages) || targetConv.messages.length === 0) {
    return rawHistory;
  }
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return targetConv.messages.slice();
  }
  var matchOffset = findWindowTailAlignmentOffset(targetConv.messages, rawHistory);
  var storedSlice = matchOffset > 0 ? targetConv.messages.slice(matchOffset) : targetConv.messages;
  var sliceConv = matchOffset > 0 ? Object.assign({}, targetConv, { messages: storedSlice }) : targetConv;

  var protectedList = ps.preserveStoredConversationToolData([sliceConv], [{
    id: conversationId,
    messages: rawHistory
  }]);
  var protectedTail = (Array.isArray(protectedList) && protectedList[0] && Array.isArray(protectedList[0].messages))
    ? protectedList[0].messages
    : rawHistory;
  if (matchOffset > 0) {
    return targetConv.messages.slice(0, matchOffset).concat(protectedTail);
  }
  return protectedTail;
}

// Hydrate outgoing agent history from authoritative VS Code globalState records
export function hydrateHistoryFromStorage(extensionContext, conversationId, rawHistory, opts) {
  var isHostAuthoritative = Boolean(opts && opts.historyMode === 'host_authoritative');
  if (!extensionContext || !conversationId || (!isHostAuthoritative && (!Array.isArray(rawHistory) || rawHistory.length === 0))) {
    return rawHistory;
  }

  try {
    var storedRaw = cs.loadStoredConversations(extensionContext);
    var storedList = typeof storedRaw === 'string' ? JSON.parse(storedRaw || '[]') : storedRaw;
    if (!Array.isArray(storedList) || storedList.length === 0) {
      return rawHistory;
    }

    var targetConv = null;
    for (var i = 0; i < storedList.length; i++) {
      if (storedList[i] && storedList[i].id === conversationId) {
        targetConv = storedList[i];
        break;
      }
    }
    return applyStoredConversationToHistory(targetConv, conversationId, rawHistory);
  } catch (hydrateErr) {
    console.debug('[CHAT] Host history hydration skipped:', hydrateErr ? hydrateErr.message : hydrateErr);
  }
  return rawHistory;
}

// Hydrate outgoing agent history asynchronously from per-chat offloaded storage or inline globalState
export async function hydrateHistoryFromStorageAsync(extensionContext, conversationId, rawHistory, opts) {
  var isHostAuthoritative = Boolean(opts && opts.historyMode === 'host_authoritative');
  if (!extensionContext || !conversationId || (!isHostAuthoritative && (!Array.isArray(rawHistory) || rawHistory.length === 0))) {
    return rawHistory;
  }
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      var loadOpts = {
        hydrateBlobs: true,
        skipBlobsUpToSeq: (opts && typeof opts.skipBlobsUpToSeq === 'number') ? opts.skipBlobsUpToSeq : 0
      };
      var offloadedConv = await csa.loadSingleOffloadedConversation(extensionContext, conversationId, loadOpts);
      if (offloadedConv) {
        return applyStoredConversationToHistory(offloadedConv, conversationId, rawHistory);
      }
    }
  } catch (asyncErr) {
    console.debug('[CHAT] Offloaded host history hydration fallback:', asyncErr ? asyncErr.message : asyncErr);
  }
  return hydrateHistoryFromStorage(extensionContext, conversationId, rawHistory, opts);
}
