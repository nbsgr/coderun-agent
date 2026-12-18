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

// Derive safe .idx.json afterSeq and opening-prompt anchor seqs from snapshots without losing LLM context
export function resolveHostHydrationWindow(v2Record, legacyCheckpoint, opts) {
  var o = opts || {};
  if (typeof o.afterSeq === 'number' && o.afterSeq > 0) {
    return {
      afterSeq: Math.floor(o.afterSeq),
      includeSeqs: Array.isArray(o.includeSeqs) ? o.includeSeqs.slice() : [],
      reason: 'explicit',
      isTailHydrated: true
    };
  }
  var afterSeq = 0;
  var includeSeqs = [];
  var reason = 'full';

  var ledgerSnap = (v2Record && v2Record.ledgerSnapshot && typeof v2Record.ledgerSnapshot.upToSeq === 'number')
    ? v2Record.ledgerSnapshot
    : null;
  var stepSnap = (v2Record && v2Record.stepFoldSnapshot && typeof v2Record.stepFoldSnapshot.upToSeq === 'number')
    ? v2Record.stepFoldSnapshot
    : null;

  if (ledgerSnap && ledgerSnap.upToSeq > 0 && ledgerSnap.content) {
    afterSeq = Math.floor(ledgerSnap.upToSeq);
    reason = 'v2_ledger_snapshot';
  }
  if (stepSnap && stepSnap.upToSeq > afterSeq && stepSnap.foldLine) {
    afterSeq = Math.floor(stepSnap.upToSeq);
    if (typeof stepSnap.turnStartSeq === 'number' && stepSnap.turnStartSeq > 0) {
      includeSeqs.push(Math.floor(stepSnap.turnStartSeq));
    }
    reason = 'v2_step_fold_snapshot';
  }
  if (afterSeq === 0 && !v2Record && legacyCheckpoint && typeof legacyCheckpoint.compactedUpToSeq === 'number' && legacyCheckpoint.compactedUpToSeq > 0) {
    afterSeq = Math.floor(legacyCheckpoint.compactedUpToSeq);
    reason = 'v1_checkpoint';
  }

  return {
    afterSeq: afterSeq,
    includeSeqs: includeSeqs,
    reason: reason,
    isTailHydrated: afterSeq > 0
  };
}

// Merge a single authoritative stored conversation onto outgoing history safely
function applyStoredConversationToHistory(targetConv, conversationId, rawHistory) {
  if (!targetConv || !Array.isArray(targetConv.messages) || targetConv.messages.length === 0) {
    return rawHistory;
  }
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return targetConv.messages.slice();
  }
  var tailCut = Number(targetConv.tailHydratedFromSeq) || 0;
  var alignedRaw = rawHistory;
  if (tailCut > 0) {
    var storedSeqSet = Object.create(null);
    for (var si = 0; si < targetConv.messages.length; si++) {
      if (targetConv.messages[si] && typeof targetConv.messages[si].seq === 'number') {
        storedSeqSet[targetConv.messages[si].seq] = true;
      }
    }
    alignedRaw = rawHistory.filter(function keepTailOrUnseq(rm) {
      if (!rm || typeof rm.seq !== 'number' || rm.seq <= 0) return true;
      return rm.seq > tailCut || Boolean(storedSeqSet[rm.seq]);
    });
    if (alignedRaw.length === 0) {
      return targetConv.messages.slice();
    }
  }

  var matchOffset = findWindowTailAlignmentOffset(targetConv.messages, alignedRaw);
  var storedSlice = matchOffset > 0 ? targetConv.messages.slice(matchOffset) : targetConv.messages;
  var sliceConv = matchOffset > 0 ? Object.assign({}, targetConv, { messages: storedSlice }) : targetConv;

  var protectedList = ps.preserveStoredConversationToolData([sliceConv], [{
    id: conversationId,
    revision: sliceConv.revision,
    messages: alignedRaw
  }]);
  var protectedTail = (Array.isArray(protectedList) && protectedList[0] && Array.isArray(protectedList[0].messages))
    ? protectedList[0].messages
    : alignedRaw;
  if (matchOffset > 0) {
    return targetConv.messages.slice(0, matchOffset).concat(protectedTail);
  }
  return protectedTail;
}

function assertExternalToolBlobsAvailable(messages, conversationId) {
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (!msg || typeof msg !== 'object') continue;
    if (msg.blobMissing === true || (msg.result && msg.result.blobMissing === true)) {
      throw new Error('External tool output blob is missing for conversation ' + conversationId + ' at message ' + (msg.seq || msg.msgId || i));
    }
  }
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
  var offloadedMode = false;
  try {
    var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    offloadedMode = Boolean(idxState && idxState.mode === 'file_offloaded');
    if (offloadedMode && extensionContext.globalStorageUri) {
      var hydWin = resolveHostHydrationWindow(opts && opts.v2CompactionRecord, opts && opts.compactCheckpoint, opts);
      var loadOpts = {
        hydrateBlobs: true,
        skipBlobsUpToSeq: (opts && typeof opts.skipBlobsUpToSeq === 'number') ? opts.skipBlobsUpToSeq : 0,
        afterSeq: hydWin.afterSeq,
        includeSeqs: hydWin.includeSeqs
      };
      var offloadedConv = await csa.loadSingleOffloadedConversation(extensionContext, conversationId, loadOpts);
      if (offloadedConv && Array.isArray(offloadedConv.messages)) {
        if (isHostAuthoritative) {
          assertExternalToolBlobsAvailable(offloadedConv.messages, conversationId);
        }
        return applyStoredConversationToHistory(offloadedConv, conversationId, rawHistory);
      }
      if (isHostAuthoritative) {
        throw new Error('Offloaded conversation history is missing or malformed: ' + conversationId);
      }
    } else if (offloadedMode && isHostAuthoritative) {
      throw new Error('Offloaded conversation storage is unavailable for: ' + conversationId);
    }
  } catch (asyncErr) {
    if (isHostAuthoritative) {
      throw new Error('Host-authoritative history hydration failed for ' + conversationId + ': ' + (asyncErr ? (asyncErr.message || String(asyncErr)) : 'unknown error'));
    }
    console.debug('[CHAT] Offloaded host history hydration fallback:', asyncErr ? asyncErr.message : asyncErr);
  }
  return hydrateHistoryFromStorage(extensionContext, conversationId, rawHistory, opts);
}
