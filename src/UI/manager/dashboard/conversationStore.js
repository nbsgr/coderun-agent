import { postSnapshot } from './postSnapshot.js';
import * as hr from '../chats/historyRequests.js';
// conversationStore.js
// Loads, saves, compares, and synchronizes dashboard conversations and usage metadata.
// Pure functions, traditional function declarations only.

import * as cq from '../subagents/childRequests.js';
import * as pu from './pendingMutations.js';
import * as ds from './dashboardState.js';
import * as sw from '../chats/slidingWindowController.js';
import * as ms from '../media/mediaUriSanitizer.js';
import * as pt from './preserveToolHistoryFields.js';
import * as sc from '../chats/showCommitState.js';

// ==========================================
// DASHBOARD CONVERSATION STORE & SYNC
// ==========================================

var THINKING_FIELD_ALIASES = {
  reasoning_content: true,
  reasoning: true,
  thought: true,
  thoughts: true,
  thinking_content: true,
  reasoning_text: true,
  reasoning_summary: true
};

function preserveThinkingFieldAlias(target, message) {
  var key = message && message.thinkingKey;
  if (!target || !THINKING_FIELD_ALIASES[key] || typeof message.thinking !== 'string') return;
  target[key] = message.thinking;
}

export function saveStateToVscode() {
  if (ds.state.isVsCode && window.VSCODE_API) {
    try {
      // Persist compact UI layout state only; full conversations reside solely on extension host storage (PR C)
      window.VSCODE_API.setState({
        openHookTurns: window.VSCODE_API.getState?.()?.openHookTurns,
        sidebarOpen: ds.state.sidebarOpen,
        sidebarWidth: ds.state.sidebarWidth,
        activeConversationId: ds.state.activeConversationId,
        selectedModel: ds.state.selectedModel,
        selectedProvider: ds.state.selectedProvider,
        workspaceFolder: ds.state.workspaceFolder
      });
    } catch (stateErr) {
      console.debug('[UI:STATE] setState skipped:', stateErr ? stateErr.message : stateErr);
    }
  }
}

// Compute a conversation's latest activity timestamp across updatedAt, message timestamps, and createdAt
export function getConversationLastActivityMs(conversation) {
  if (!conversation || typeof conversation !== 'object') return 0;
  var latest = Math.max(Number(conversation.updatedAt) || 0, Number(conversation.createdAt) || 0);
  var msgs = Array.isArray(conversation.messages) ? conversation.messages : [];
  for (var i = msgs.length - 1; i >= 0; i--) {
    var msgTs = msgs[i] && Number(msgs[i].timestamp);
    if (Number.isFinite(msgTs) && msgTs > latest) {
      latest = msgTs;
    }
  }
  return latest;
}

function compareConversationsByRecentActivity(a, b) {
  return getConversationLastActivityMs(b) - getConversationLastActivityMs(a);
}

// Sort conversations in-place from most recent activity (top) to oldest (bottom)
export function sortConversationsByRecentActivity(list) {
  if (!Array.isArray(list) || list.length <= 1) return list;
  list.sort(compareConversationsByRecentActivity);
  return list;
}

export function loadConversations() {
  if (ds.state.isVsCode) {
    return;
  }
  try {
    ds.state.conversations = JSON.parse(localStorage.getItem(ds.STORAGE_KEY) || "[]");
    sortConversationsByRecentActivity(ds.state.conversations);
  } catch (loadErr) {
    console.debug('[UI:STORAGE] localStorage load fallback:', loadErr ? loadErr.message : loadErr);
    ds.state.conversations = [];
  }
}

function findConversationById(list, convId) {
  if (!Array.isArray(list) || !convId) return null;
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === convId) {
      return list[i];
    }
  }
  return null;
}

var _uiMsgCounter = 0;

function ensureUiMsgId(msg) {
  if (msg && typeof msg === 'object' && (!msg.msgId || typeof msg.msgId !== 'string')) {
    _uiMsgCounter += 1;
    msg.msgId = 'uim_' + Date.now() + '_' + _uiMsgCounter;
  }
  return msg;
}

function isConversationWindowed(conv) {
  return Boolean(
    conv &&
    typeof conv === 'object' &&
    (conv.isWindowed === true || conv.hasMoreOlder === true || conv.hasMoreNewer === true || (typeof conv.windowStartIndex === 'number' && conv.windowStartIndex > 0))
  );
}

function stripWindowFieldsForPortableCopy(conv) {
  if (!conv || typeof conv !== 'object') return conv;
  var clean = Object.assign({}, conv);
  delete clean.isWindowed;
  delete clean.hasMoreOlder;
  delete clean.hasMoreNewer;
  delete clean.windowStartIndex;
  delete clean.windowStartSeq;
  delete clean.windowEndIndex;
  delete clean.windowEndSeq;
  delete clean.totalMessageCount;
  return clean;
}

function getUiStorageBudget() {
  var raw = typeof window !== 'undefined' && window._coderunStorageBudget && typeof window._coderunStorageBudget === 'object'
    ? window._coderunStorageBudget
    : {};
  return {
    webviewCacheMaxBytes: typeof raw.webviewCacheMaxBytes === 'number' && raw.webviewCacheMaxBytes > 0 ? raw.webviewCacheMaxBytes : 10485760,
    maxInactiveCachedChats: typeof raw.maxInactiveCachedChats === 'number' && raw.maxInactiveCachedChats > 0 ? raw.maxInactiveCachedChats : 2
  };
}

function estimateConversationHeapBytes(conv) {
  if (!conv || conv.isSummaryOnly === true || !Array.isArray(conv.messages)) return 0;
  return sw.computeMessagesSerializedBytes(conv.messages);
}

function collapseConversationToSummaryStub(conv) {
  if (!conv || typeof conv !== 'object' || conv.isSummaryOnly === true) return;
  var lastText = '';
  if (typeof conv.preview === 'string' && conv.preview) {
    lastText = conv.preview;
  } else if (Array.isArray(conv.messages) && conv.messages.length > 0) {
    var tailMsg = conv.messages[conv.messages.length - 1];
    if (tailMsg && typeof tailMsg.content === 'string') {
      lastText = tailMsg.content.slice(0, 140);
    }
  }
  conv.preview = lastText;
  conv.messageCount = typeof conv.totalMessageCount === 'number' && conv.totalMessageCount > 0
    ? conv.totalMessageCount
    : (Array.isArray(conv.messages) ? conv.messages.length : Number(conv.messageCount || 0));
  conv.isSummaryOnly = true;
  delete conv.messages;
  delete conv.isWindowed;
  delete conv.hasMoreOlder;
  delete conv.hasMoreNewer;
  delete conv.windowStartIndex;
  delete conv.windowStartSeq;
  delete conv.windowEndIndex;
  delete conv.windowEndSeq;
  delete conv.totalMessageCount;
}

// Revert excess inactive hydrated conversations back to light summary stubs within 10 MB / 2 chats
export function enforceInactiveConversationCacheCap(activeConvId) {
  if (!ds.state.isVsCode || !Array.isArray(ds.state.conversations)) return 0;
  var budget = getUiStorageBudget();
  var activeId = activeConvId || ds.state.activeConversationId || '';
  var inactiveHydrated = [];
  var totalBytes = 0;

  for (var i = 0; i < ds.state.conversations.length; i++) {
    var conv = ds.state.conversations[i];
    if (!conv || !conv.id || conv.id === activeId || conv.isSummaryOnly === true) continue;
    if (pu.hasDraft(conv.id) || ds.state.streamingConversationIds?.[conv.id]) continue;
    var estBytes = estimateConversationHeapBytes(conv);
    totalBytes += estBytes;
    inactiveHydrated.push({
      conv: conv,
      bytes: estBytes,
      activityMs: getConversationLastActivityMs(conv)
    });
  }

  if (inactiveHydrated.length <= budget.maxInactiveCachedChats && totalBytes <= budget.webviewCacheMaxBytes) {
    return 0;
  }

  inactiveHydrated.sort(function compareByOldestActivity(a, b) {
    return a.activityMs - b.activityMs;
  });

  var evicted = 0;
  var remainingCount = inactiveHydrated.length;
  var remainingBytes = totalBytes;
  for (var k = 0; k < inactiveHydrated.length; k++) {
    if (remainingCount <= budget.maxInactiveCachedChats && remainingBytes <= budget.webviewCacheMaxBytes) {
      break;
    }
    var target = inactiveHydrated[k];
    var registry = typeof window !== 'undefined' && window._chatCtxRegistry;
    if (registry && registry[target.conv.id]?.S?.isStreaming) continue;
    if (registry) delete registry[target.conv.id];
    collapseConversationToSummaryStub(target.conv);
    remainingCount -= 1;
    remainingBytes -= target.bytes;
    evicted += 1;
  }
  return evicted;
}

function sendConversationDeltaToHost(conv, upsertMessages, deltaMeta) {
  if (!conv || !conv.id || !ds.state.isVsCode || !window.VSCODE_API) return;
  var msgSubset = Array.isArray(upsertMessages) ? upsertMessages : [];
  var portableConv = ms.sanitizeConversationsForStorage([Object.assign({ id: conv.id, messages: msgSubset })])[0] || { id: conv.id, messages: [] };
  var mutationId = globalThis.crypto.randomUUID();
  pu.begin(conv.id, mutationId);
  var deltaPayload = {
    mutationId,
    baseRevision: Number(conv.revision) || 0,
    conversationId: conv.id,
    title: conv.title,
    updatedAt: conv.updatedAt,
    createdAt: conv.createdAt,
    model: conv.model,
    provider: conv.provider,
    plan: conv.plan,
    usage: conv.usage,
    compactCheckpoint: conv.compactCheckpoint,
    v2CompactionCheckpoint: conv.v2CompactionCheckpoint,
    upsertMessages: Array.isArray(portableConv.messages) ? portableConv.messages : []
  };
  if (deltaMeta && typeof deltaMeta === 'object') {
    if (deltaMeta.editMessageId) deltaPayload.editMessageId = deltaMeta.editMessageId;
    if (typeof deltaMeta.truncateFromSeq === 'number' && deltaMeta.truncateFromSeq > 0) {
      deltaPayload.truncateFromSeq = deltaMeta.truncateFromSeq;
    }
  }
  window.VSCODE_API.postMessage({
    type: "saveConversationDelta",
    conversationId: conv.id,
    delta: deltaPayload
  });
}

export function saveConversations(changedConvId, opts) {
  saveStateToVscode();
  if (ds.state.isVsCode && window.VSCODE_API) {
    if (typeof changedConvId === 'string' && changedConvId) {
      var targetConv = findConversationById(ds.state.conversations, changedConvId);
      if (targetConv) {
        if (targetConv.isSummaryOnly === true) {
          return;
        }
        if (isConversationWindowed(targetConv) || opts?.upsertMessages) {
          sendConversationDeltaToHost(
            targetConv,
            opts && Array.isArray(opts.upsertMessages) ? opts.upsertMessages : null,
            opts && opts.deltaMeta ? opts.deltaMeta : null
          );
          return;
        }
        var portableSingle = ms.sanitizeConversationsForStorage([stripWindowFieldsForPortableCopy(targetConv)]);
        postSnapshot({
          type: "saveConversations",
          changedIds: [changedConvId],
          partialConversations: JSON.stringify(portableSingle)
        }, portableSingle);
        return;
      }
    }
    var nonWindowedLoaded = [];
    for (var li = 0; li < ds.state.conversations.length; li++) {
      var candidate = ds.state.conversations[li];
      if (!candidate || candidate.isSummaryOnly === true) continue;
      if (isConversationWindowed(candidate)) {
        sendConversationDeltaToHost(candidate, null, null);
        continue;
      }
      nonWindowedLoaded.push(stripWindowFieldsForPortableCopy(candidate));
    }
    if (nonWindowedLoaded.length > 0) {
      var portableAll = ms.sanitizeConversationsForStorage(nonWindowedLoaded);
      postSnapshot({
        type: "saveConversations",
        conversations: JSON.stringify(portableAll)
      }, portableAll);
    }
    return;
  }

  var portableConversations = ms.sanitizeConversationsForStorage(ds.state.conversations);
  var raw = JSON.stringify(portableConversations);
  try {
    localStorage.setItem(ds.STORAGE_KEY, raw);
  } catch (_) {
    // Intentionally ignore if localStorage write access is restricted or quota exceeded
  }
}

export function saveSelectedModel() {
  saveStateToVscode();
  try {
    localStorage.setItem(ds.MODEL_KEY, ds.state.selectedModel);
  } catch (_) {
    // Intentionally ignore if localStorage write access is restricted
  }
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "saveSelectedModel", model: ds.state.selectedModel, provider: ds.state.selectedProvider });
  }
  if (typeof window.refreshActiveChatUsage === 'function') {
    window.refreshActiveChatUsage();
  }
}

export function prefetchSubagentsAndTraces(sessionId) {
  if (!sessionId || !ds.state.isVsCode || !window.VSCODE_API) return;
  cq.requestChildren(sessionId, 'getSubagents');
  cq.requestChildren(sessionId, 'getSubagentTraces');
}

function areConversationMessagesEqual(prevConv, nextConv) {
  if (!prevConv || !nextConv || prevConv.id !== nextConv.id) return false;
  var prevMsgs = Array.isArray(prevConv.messages) ? prevConv.messages : [];
  var nextMsgs = Array.isArray(nextConv.messages) ? nextConv.messages : [];
  if (prevMsgs.length !== nextMsgs.length) return false;
  try {
    return JSON.stringify(prevMsgs) === JSON.stringify(nextMsgs) &&
      JSON.stringify(prevConv.plan || null) === JSON.stringify(nextConv.plan || null) &&
      JSON.stringify(prevConv.compactCheckpoint || null) === JSON.stringify(nextConv.compactCheckpoint || null);
  } catch (cmpErr) {
    console.debug('[DASHBOARD] Conversation equality fallback:', cmpErr ? cmpErr.message : cmpErr);
    return false;
  }
}

export function loadConversationsFromExtension(conversationsJson, selectedModel, selectedProvider, metaExtras) {
  var prevActiveId = ds.state.activeConversationId;
  var prevActiveConv = null;
  if (prevActiveId) {
    for (var pIdx = 0; pIdx < ds.state.conversations.length; pIdx++) {
      if (ds.state.conversations[pIdx] && ds.state.conversations[pIdx].id === prevActiveId) {
        prevActiveConv = ds.state.conversations[pIdx];
        break;
      }
    }
  }

  if (metaExtras && typeof metaExtras === 'object') {
    if (metaExtras.subagentCounts && typeof metaExtras.subagentCounts === 'object') {
      ds.state.subagentCountsBySession = ds.state.subagentCountsBySession || {};
      for (var scSid in metaExtras.subagentCounts) {
        if (Object.prototype.hasOwnProperty.call(metaExtras.subagentCounts, scSid)) {
          var nextCnt = Number(metaExtras.subagentCounts[scSid]) || 0;
          if (nextCnt > (ds.state.subagentCountsBySession[scSid] || 0)) {
            ds.state.subagentCountsBySession[scSid] = nextCnt;
          }
        }
      }
    }
    if (metaExtras.pinnedModels && typeof metaExtras.pinnedModels === 'object') {
      ds.state.pinnedModels = metaExtras.pinnedModels;
      try {
        localStorage.setItem("coderun_pinned_models", JSON.stringify(ds.state.pinnedModels));
      } catch (pinLsErr) {
        console.debug('[DASHBOARD] Ignored pinnedModels localStorage write error:', pinLsErr ? pinLsErr.message : pinLsErr);
      }
    }
    if (metaExtras.decisions && typeof metaExtras.decisions === 'object') {
      ds.state.alwaysDecisions = metaExtras.decisions;
    }
    if (metaExtras.storageBudget && typeof metaExtras.storageBudget === 'object' && typeof window !== 'undefined') {
      window._coderunStorageBudget = metaExtras.storageBudget;
    }
  }

  try {
    var extConvs = typeof conversationsJson === "string" ? JSON.parse(conversationsJson || "[]") : Array.isArray(conversationsJson) ? conversationsJson : [];
    if (extConvs && extConvs.length > 0) {
      var cleanConvs = [];
      for (var i = 0; i < extConvs.length; i++) {
        if (extConvs[i]) {
          var c = extConvs[i];
          if (c.messages) {
            var cleanMsgs = [];
            for (var j = 0; j < c.messages.length; j++) {
              if (c.messages[j]) cleanMsgs.push(c.messages[j]);
            }
            c.messages = cleanMsgs;
          }
          cleanConvs.push(c);
        }
      }
      var incoming = new Map();
      for (var row of cleanConvs) incoming.set(row.id, row);
      for (var local of ds.state.conversations) {
        if (local && !local.isSummaryOnly && (pu.hasDraft(local.id) || ds.state.streamingConversationIds?.[local.id])) {
          incoming.set(local.id, local);
        }
      }
      cleanConvs = Array.from(incoming.values());
      sortConversationsByRecentActivity(cleanConvs);
      ds.state.conversations = cleanConvs;
      saveStateToVscode();
      if (!ds.state.isVsCode) {
        try {
          localStorage.setItem(ds.STORAGE_KEY, JSON.stringify(ds.state.conversations));
        } catch (lsErr) {
          console.debug('[DASHBOARD] Ignored localStorage quota/write error on loadConversations:', lsErr ? lsErr.message : lsErr);
        }
      }
    }
  } catch (loadErr) {
    console.debug('[DASHBOARD] Ignored extension conversation parse error:', loadErr ? loadErr.message : loadErr);
  }

  try {
    if (selectedModel) {
      ds.state.selectedModel = selectedModel;
      saveStateToVscode();
      try {
        localStorage.setItem(ds.MODEL_KEY, ds.state.selectedModel);
      } catch (modelLsErr) {
        console.debug('[DASHBOARD] Ignored model localStorage write error:', modelLsErr ? modelLsErr.message : modelLsErr);
      }
    }
    if (selectedProvider) {
      ds.state.selectedProvider = selectedProvider;
    }
  } catch (selErr) {
    console.debug('[DASHBOARD] Ignored model selection load error:', selErr ? selErr.message : selErr);
  }
  ds.hooks.renderSidebar();

  var hasActive = false;
  var nextActiveConv = null;
  if (ds.state.activeConversationId) {
    for (var aIdx = 0; aIdx < ds.state.conversations.length; aIdx++) {
      if (ds.state.conversations[aIdx].id === ds.state.activeConversationId) {
        hasActive = true;
        nextActiveConv = ds.state.conversations[aIdx];
        break;
      }
    }
  }
  if (ds.state.activeConversationId && hasActive) {
    var chatContainer = document.getElementById("chat-area-container");
    var alreadyRenderedChat = Boolean(chatContainer && chatContainer.children && chatContainer.children.length > 0);
    if (alreadyRenderedChat && prevActiveConv && prevActiveConv.isSummaryOnly !== true && nextActiveConv && nextActiveConv.isSummaryOnly !== true && areConversationMessagesEqual(prevActiveConv, nextActiveConv)) {
      prefetchSubagentsAndTraces(ds.state.activeConversationId);
    } else {
      ds.hooks.selectConversation(ds.state.activeConversationId, { skipSidebarRender: true });
    }
  } else if (ds.state.conversations.length) {
    ds.hooks.selectConversation(ds.state.conversations[0].id, { skipSidebarRender: true });
  } else {
    ds.hooks.selectConversation(null, { skipSidebarRender: true });
  }
  ds.hooks.updateModelSelectValue();
  ds.hooks.updateModelStatus();
}

// Merge an on-demand hydrated single conversation into UI state and render if active
export function handleSingleConversationLoaded(msg) {
  var convId = (msg && (msg.conversationId || (msg.conversation && msg.conversation.id))) || '';
  if (convId && ds.state.loadingConversationIds) {
    delete ds.state.loadingConversationIds[convId];
  }
  var conv = msg && msg.conversation;
  var existing = findConversationById(ds.state.conversations, convId);
  var chat = globalThis.window?._chatCtxRegistry?.[convId];
  // A delayed read cannot replace a newer revision, an unacknowledged edit or a live stream.
  if (msg?.error) {
    sc.showCommitState(chat, 'Load failed');
    console.error('[CHAT] Conversation load failed', convId, msg.error);
    globalThis.window?.webviewAlert?.('Unable to load this conversation. ' + msg.error);
    return;
  }
  if (existing && !existing.isSummaryOnly && (pu.hasDraft(convId) || chat?.S?.isStreaming ||
      (conv && (Number(conv.revision) || 0) < (Number(existing.revision) || 0)))) return;
  if (!conv || !conv.id) {
    if (convId && ds.state.activeConversationId === convId && typeof ds.hooks.selectConversation === 'function') {
      ds.hooks.selectConversation(null);
    }
    return;
  }

  pu.failed.delete(convId);
  conv.isSummaryOnly = false;
  if (Array.isArray(conv.messages)) {
    var cleanMsgs = [];
    for (var i = 0; i < conv.messages.length; i++) {
      if (conv.messages[i]) cleanMsgs.push(conv.messages[i]);
    }
    conv.messages = cleanMsgs;
  }

  var replaced = false;
  for (var ci = 0; ci < ds.state.conversations.length; ci++) {
    if (ds.state.conversations[ci] && ds.state.conversations[ci].id === conv.id) {
      ds.state.conversations[ci] = conv;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    ds.state.conversations.unshift(conv);
  }
  sortConversationsByRecentActivity(ds.state.conversations);
  if (msg.storageBudget && typeof msg.storageBudget === 'object' && typeof window !== 'undefined') {
    window._coderunStorageBudget = msg.storageBudget;
  }
  enforceInactiveConversationCacheCap(ds.state.activeConversationId || conv.id);

  if (ds.state.activeConversationId === conv.id && typeof ds.hooks.selectConversation === 'function') {
    ds.hooks.selectConversation(conv.id);
  } else if (typeof ds.hooks.renderSidebar === 'function') {
    ds.hooks.renderSidebar();
  }
}

// Full-save receipts cannot settle unrelated streaming delta requests.
export function handleSnapshotAck(message) {
  for (var receipt of message.receipts || []) {
    for (var target of receipt.ids) {
      if (!pu.pending.get(target)?.has(receipt.token)) continue;
      var rejected = Boolean(message.error && (!message.staleIds?.length || message.staleIds.includes(target)));
      pu.settle(target, receipt.token, rejected);
    }
  }
  if (message.error) {
    // A mixed batch can include committed chats and a separate stale draft.
    globalThis.window?.webviewAlert?.('Save failed. ' + message.error);
  }
  for (var [id, revision] of Object.entries(message.revisions || {})) {
    var conversation = findConversationById(ds.state.conversations, id);
    if (conversation && Number.isInteger(revision) && revision > (conversation.revision || 0)) {
      conversation.revision = revision;
    }
  }
}

// Reconcile host-assigned seq values onto UI messages after a delta upsert
export function handleConversationDeltaAck(msg) {
  if (!msg || !msg.conversationId) return;
  var conv = findConversationById(ds.state.conversations, msg.conversationId);
  if (!conv) return;
  var rejected = Boolean(msg.conflicts?.length || msg.committed === false);
  pu.settle(conv.id, msg.mutationId, rejected);
  var stale = Number.isInteger(msg.revision) && msg.revision < (Number(conv.revision) || 0);
  if (stale && !rejected) return;
  if (Number.isInteger(msg.revision) && !stale) conv.revision = msg.revision;
  if (!rejected && typeof msg.totalMessageCount === 'number' && msg.totalMessageCount >= 0) {
    conv.totalMessageCount = msg.totalMessageCount;
  }
  var assigns = Array.isArray(msg.seqAssigns) ? msg.seqAssigns : [];
  if (!rejected && assigns.length > 0 && Array.isArray(conv.messages)) {
    var headers = new Map();
    for (var header of msg.toolHeaders || []) headers.set(header.msgId, header);
    var assignMap = Object.create(null);
    for (var ai = 0; ai < assigns.length; ai++) {
      var a = assigns[ai];
      if (a && a.msgId && typeof a.seq === 'number') {
        assignMap[a.msgId] = a.seq;
      }
    }
    for (var mi = 0; mi < conv.messages.length; mi++) {
      var m = conv.messages[mi];
      if (m && m.msgId && Object.prototype.hasOwnProperty.call(assignMap, m.msgId)) {
        m.seq = assignMap[m.msgId];
        var projected = headers.get(m.msgId);
        if (projected?.toolProjection && projected.seq === m.seq && projected.role === m.role) {
          conv.messages[mi] = projected;
        }
      }
    }
  }
  var activeReg = (typeof window !== 'undefined' && window._chatCtxRegistry) ? window._chatCtxRegistry : null;
  var ackChatCtx = activeReg ? activeReg[msg.conversationId] : null;
  if (rejected) {
    var state = msg.conflicts?.length || /revision|conflict/i.test(msg.error || '') ? 'Conflict' : 'Save failed';
    sc.showCommitState(ackChatCtx, state);
    // Keep the unsaved draft visible until the user explicitly reloads.
    globalThis.window?.webviewAlert?.(state + '. ' + (msg.error || 'Reload the conversation before editing.'));
    return;
  }
  if (pu.pending.has(conv.id) || pu.failed.has(conv.id)) return;
  // A usage-only receipt cannot certify a failed or interrupted turn.
  if (!msg.mutationId && !assigns.length && ['Save failed', 'Interrupted', 'Stopped', 'Error'].includes(ackChatCtx?.S?.commitState)) return;
  if (ackChatCtx && (!ackChatCtx.S || !ackChatCtx.S.isStreaming)) {
    sc.showCommitState(ackChatCtx, 'Saved');
  }
}

// Merge host-acknowledged turn records into store state cleanly without re-posting full snapshots
function compareRecoverySequence(first, second) {
  return first.seq - second.seq;
}

export function applyHostTurnDeltaToStore(convId, deltaPayload, fallbackConv) {
  var delta = deltaPayload && typeof deltaPayload === 'object' ? deltaPayload : null;
  if (!delta) return { updated: false, appended: 0 };
  var targetId = convId || delta.conversationId || '';
  var conversation = findConversationById(ds.state.conversations, targetId) || fallbackConv || null;
  if (!conversation || conversation.isSummaryOnly === true) {
    return { updated: false, appended: 0 };
  }
  // Reject a delayed recovery before it can regress the visible messages or revision.
  if (delta.type === 'recoveredTurn' && Number.isInteger(delta.revision)) {
    if (delta.revision < (Number(conversation.revision) || 0)) return { updated: false, appended: 0 };
    conversation.revision = delta.revision;
  }
  if (!Array.isArray(conversation.messages)) {
    conversation.messages = [];
  }
  var byMsgId = Object.create(null);
  var bySeq = Object.create(null);
  for (var i = 0; i < conversation.messages.length; i++) {
    var existing = conversation.messages[i];
    if (!existing) continue;
    if (typeof existing.msgId === 'string' && existing.msgId) {
      byMsgId[existing.msgId] = i;
    }
    if (typeof existing.seq === 'number' && existing.seq > 0) {
      bySeq[existing.seq] = i;
    }
  }

  var incoming = Array.isArray(delta.messages) ? delta.messages : [];
  var appended = 0;
  for (var ri = 0; ri < incoming.length; ri++) {
    var rec = incoming[ri];
    if (!rec || typeof rec !== 'object') continue;
    var recMsgId = (typeof rec.msgId === 'string' && rec.msgId) ? rec.msgId : '';
    var recSeq = (typeof rec.seq === 'number' && Number.isFinite(rec.seq) && rec.seq > 0) ? rec.seq : 0;
    var pos = -1;
    if (recMsgId && Object.prototype.hasOwnProperty.call(byMsgId, recMsgId)) {
      pos = byMsgId[recMsgId];
    } else if (recSeq > 0 && Object.prototype.hasOwnProperty.call(bySeq, recSeq) &&
        (!recMsgId || !conversation.messages[bySeq[recSeq]].msgId)) {
      pos = bySeq[recSeq];
    }
    if (pos !== -1) {
      var prevMsg = conversation.messages[pos];
      var merged = Object.assign({}, prevMsg, rec);
      pt.preserveExistingToolFields(merged, prevMsg);
      pt.preserveExistingAssistantFields(merged, prevMsg);
      if (!merged.signatures && prevMsg && prevMsg.signatures) {
        merged.signatures = prevMsg.signatures;
      }
      conversation.messages[pos] = merged;
      if (merged.msgId) byMsgId[merged.msgId] = pos;
      if (typeof merged.seq === 'number' && merged.seq > 0) bySeq[merged.seq] = pos;
    } else {
      var nextEntry = Object.assign({}, rec);
      ensureUiMsgId(nextEntry);
      var newIdx = conversation.messages.length;
      conversation.messages.push(nextEntry);
      byMsgId[nextEntry.msgId] = newIdx;
      if (typeof nextEntry.seq === 'number' && nextEntry.seq > 0) bySeq[nextEntry.seq] = newIdx;
      if (Number.isFinite(conversation.totalMessageCount)) {
        conversation.totalMessageCount += 1;
      }
      appended += 1;
    }
  }

  // A replay can supply a missing result before a reply already mounted in the UI.
  if (delta.type === 'recoveredTurn' && incoming.length) {
    if (Number.isInteger(delta.totalMessageCount)) conversation.totalMessageCount = delta.totalMessageCount;
    var sequenced = [];
    for (var item of conversation.messages) {
      if (item.seq > 0) sequenced.push(item);
    }
    sequenced.sort(compareRecoverySequence);
    var cursor = 0;
    for (var slot = 0; slot < conversation.messages.length; slot++) {
      if (conversation.messages[slot].seq > 0) conversation.messages[slot] = sequenced[cursor++];
    }
  }
  if (delta.plan !== undefined) {
    conversation.plan = delta.plan;
  }
  conversation.updatedAt = Date.now();
  sortConversationsByRecentActivity(ds.state.conversations);
  saveStateToVscode();
  if (ds.hooks && typeof ds.hooks.renderSidebar === 'function') {
    ds.hooks.renderSidebar();
  }
  return { updated: true, appended: appended };
}

// Prepend older turns received from the host idempotently without duplicating loaded messages
export function handleOlderTurnsLoaded(msg) {
  var convId = msg && msg.conversationId;
  if (convId && ds.state.loadingOlderConversationIds) {
    delete ds.state.loadingOlderConversationIds[convId];
  }
  if (!convId) return;
  var conv = findConversationById(ds.state.conversations, convId);
  if (!conv) return;

  if (!hr.acceptHistory(conv, msg, 'pendingOlder')) return;
  var existing = Array.isArray(conv.messages) ? conv.messages : [];
  var existingSeqs = Object.create(null);
  var existingMsgIds = Object.create(null);
  for (var ei = 0; ei < existing.length; ei++) {
    var em = existing[ei];
    if (!em) continue;
    if (typeof em.seq === 'number' && em.seq > 0) existingSeqs[em.seq] = true;
    if (typeof em.msgId === 'string' && em.msgId) existingMsgIds[em.msgId] = true;
  }

  var incomingOlder = Array.isArray(msg.olderMessages) ? msg.olderMessages : [];
  var uniqueOlder = [];
  for (var oi = 0; oi < incomingOlder.length; oi++) {
    var om = incomingOlder[oi];
    if (!om) continue;
    if (typeof om.seq === 'number' && om.seq > 0 && existingSeqs[om.seq]) continue;
    if (typeof om.msgId === 'string' && om.msgId && existingMsgIds[om.msgId]) continue;
    uniqueOlder.push(om);
  }

  conv.messages = uniqueOlder.concat(existing);
  conv.windowStartIndex = typeof msg.windowStartIndex === 'number' ? msg.windowStartIndex : 0;
  conv.windowStartSeq = typeof msg.windowStartSeq === 'number' ? msg.windowStartSeq : 0;
  conv.hasMoreOlder = Boolean(msg.hasMoreOlder);
  conv.totalMessageCount = typeof msg.totalMessageCount === 'number' ? msg.totalMessageCount : conv.messages.length;
  conv.isWindowed = Boolean(conv.hasMoreOlder || conv.hasMoreNewer || conv.windowStartIndex > 0);

  if (ds.state.activeConversationId === conv.id) {
    if (typeof window !== 'undefined' && typeof window.prependOlderHistoryTurns === 'function') {
      window.prependOlderHistoryTurns(conv, uniqueOlder, msg);
    } else if (typeof ds.hooks.prependOlderHistoryTurns === 'function') {
      ds.hooks.prependOlderHistoryTurns(conv, uniqueOlder, msg);
    } else if (typeof ds.hooks.selectConversation === 'function') {
      ds.hooks.selectConversation(conv.id, { skipSidebarRender: true });
    }
  }
}

// Merge newer window slice or jump-to-latest tail received from the host idempotently
export function handleNewerTurnsLoaded(msg) {
  var convId = msg && msg.conversationId;
  if (!convId) return;
  var conv = findConversationById(ds.state.conversations, convId);
  if (!conv) return;

  var request = hr.acceptHistory(conv, msg, 'pendingNewer');
  if (!request) return;
  var incomingNewer = Array.isArray(msg.newerMessages) ? msg.newerMessages : [];
  var uniqueNewer = [];

  if (msg.jumpToLatest) {
    conv.messages = incomingNewer.slice();
    conv.windowStartIndex = typeof msg.windowStartIndex === 'number' ? msg.windowStartIndex : 0;
    conv.windowStartSeq = typeof msg.windowStartSeq === 'number' ? msg.windowStartSeq : 0;
    conv.windowEndIndex = typeof msg.windowEndIndex === 'number' ? msg.windowEndIndex : (conv.messages.length - 1);
    conv.windowEndSeq = typeof msg.windowEndSeq === 'number' ? msg.windowEndSeq : 0;
    conv.hasMoreOlder = Boolean(msg.hasMoreOlder);
    conv.hasMoreNewer = Boolean(msg.hasMoreNewer);
    conv.totalMessageCount = typeof msg.totalMessageCount === 'number' ? msg.totalMessageCount : conv.messages.length;
    conv.isWindowed = Boolean(conv.hasMoreOlder || conv.hasMoreNewer || conv.windowStartIndex > 0);
    uniqueNewer = conv.messages;
  } else {
    var existing = Array.isArray(conv.messages) ? conv.messages : [];
    var existingSeqs = Object.create(null);
    var existingMsgIds = Object.create(null);
    for (var ei = 0; ei < existing.length; ei++) {
      var em = existing[ei];
      if (!em) continue;
      if (typeof em.seq === 'number' && em.seq > 0) existingSeqs[em.seq] = true;
      if (typeof em.msgId === 'string' && em.msgId) existingMsgIds[em.msgId] = true;
    }

    for (var ni = 0; ni < incomingNewer.length; ni++) {
      var nm = incomingNewer[ni];
      if (!nm) continue;
      if (typeof nm.seq === 'number' && nm.seq > 0 && existingSeqs[nm.seq]) continue;
      if (typeof nm.msgId === 'string' && nm.msgId && existingMsgIds[nm.msgId]) continue;
      uniqueNewer.push(nm);
    }

    conv.messages = existing.concat(uniqueNewer);
    if (typeof msg.windowEndIndex === 'number') {
      conv.windowEndIndex = msg.windowEndIndex;
    }
    if (typeof msg.windowEndSeq === 'number') {
      conv.windowEndSeq = msg.windowEndSeq;
    }
    conv.hasMoreNewer = Boolean(msg.hasMoreNewer);
    conv.totalMessageCount = typeof msg.totalMessageCount === 'number' ? msg.totalMessageCount : conv.messages.length;
    conv.isWindowed = Boolean(conv.hasMoreOlder || conv.hasMoreNewer || conv.windowStartIndex > 0);
  }

  if (ds.state.activeConversationId === conv.id) {
    if (typeof window !== 'undefined' && typeof window.appendNewerHistoryTurns === 'function') {
      window.appendNewerHistoryTurns(conv, uniqueNewer, msg);
    } else if (typeof ds.hooks.appendNewerHistoryTurns === 'function') {
      ds.hooks.appendNewerHistoryTurns(conv, uniqueNewer, msg);
    } else if (typeof ds.hooks.selectConversation === 'function') {
      ds.hooks.selectConversation(conv.id, { skipSidebarRender: true });
    }
    if (msg.jumpToLatest && request.resume) request.resume();
  }
}

export function saveConversationMessage(convId, role, content, extra) {
  extra = extra || {};
  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === convId) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  if (!conversation) return;
  if (!conversation.schemaVersion || conversation.schemaVersion < 4) {
    conversation.schemaVersion = 4;
  }
  if (!conversation.messages) conversation.messages = [];
  if (!conversation.model && ds.state.selectedModel) conversation.model = ds.state.selectedModel;
  if (!conversation.provider && ds.state.selectedProvider) conversation.provider = ds.state.selectedProvider;

  var message = { 
    role: role, 
    content: content || "", 
    timestamp: Date.now(),
    model: extra.model || ds.state.selectedModel || '',
    provider: extra.provider || ds.state.selectedProvider || ''
  };
  if (role === 'user') {
    message.kind = 'user';
    if (extra.queuedId) message.msgId = extra.queuedId;
  }
  if (extra.thinking) message.thinking = extra.thinking;
  if (extra.thinkingKey) message.thinkingKey = extra.thinkingKey;
  if (extra.signatures) message.signatures = extra.signatures;
  if (extra.reasoning_content) message.reasoning_content = extra.reasoning_content;
  if (extra.thought) message.thought = extra.thought;
  if (extra.reasoning) message.reasoning = extra.reasoning;
  if (extra.sources) message.sources = extra.sources;
  if (extra.image) message.image = extra.image;
  if (extra.images) message.images = extra.images;
  if (extra.imageNames) message.imageNames = extra.imageNames;
  if (extra.attachments) message.attachments = extra.attachments;
  if (extra.media) message.media = extra.media;
  if (extra.tool_calls) message.tool_calls = extra.tool_calls;
  if (extra.tool_call_id) message.tool_call_id = extra.tool_call_id;
  if (extra.tool_name) message.tool_name = extra.tool_name;
  if (Object.hasOwn(extra, 'result')) message.result = extra.result;
  if (extra.error) message.error = extra.error;
  preserveThinkingFieldAlias(message, message);

  var last = conversation.messages[conversation.messages.length - 1];
  var touchedMsg = null;
  if (last && last.role === role && role === 'assistant' && !last.tool_calls && !message.tool_calls) {
    ensureUiMsgId(last);
    if (content) last.content = content;
    if (message.thinking) last.thinking = message.thinking;
    if (message.thinkingKey) last.thinkingKey = message.thinkingKey;
    if (message.reasoning_content) last.reasoning_content = message.reasoning_content;
    if (message.thought) last.thought = message.thought;
    if (message.reasoning) last.reasoning = message.reasoning;
    if (message.sources) last.sources = message.sources;
    if (message.media) last.media = message.media;
    if (message.tool_calls) last.tool_calls = message.tool_calls;
    if (message.tool_name) last.tool_name = message.tool_name;
    if (message.result) last.result = message.result;
    if (message.error) last.error = message.error;
    if (message.signatures) last.signatures = message.signatures;
    if (message.thinkingKey) last.thinkingKey = message.thinkingKey;
    preserveThinkingFieldAlias(last, message);
    touchedMsg = last;
  } else {
    ensureUiMsgId(message);
    conversation.messages.push(message);
    if (typeof conversation.totalMessageCount === 'number') {
      conversation.totalMessageCount += 1;
    }
    touchedMsg = message;
  }

  if (conversation.title === "New chat" && role === "user" && content) {
    conversation.title = content.slice(0, 44) + (content.length > 44 ? "..." : "");
  }

  conversation.updatedAt = message.timestamp || Date.now();
  sortConversationsByRecentActivity(ds.state.conversations);
  saveConversations(convId, { upsertMessages: [touchedMsg] });
  ds.hooks.renderSidebar();
}

export function saveConversationMessageBatch(convId, newMessages, plan) {
  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === convId) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  if (!conversation) return;
  if (!conversation.schemaVersion || conversation.schemaVersion < 4) {
    conversation.schemaVersion = 4;
  }
  if (!conversation.messages) conversation.messages = [];
  if (!conversation.model && ds.state.selectedModel) conversation.model = ds.state.selectedModel;
  if (!conversation.provider && ds.state.selectedProvider) conversation.provider = ds.state.selectedProvider;

  var deltaUpserts = [];
  if (newMessages && newMessages.length) {
    var firstNew = newMessages[0];
    var firstNewText = firstNew && typeof firstNew.content === 'string' ? firstNew.content.trim() : '';
    var isFirstNewSynthetic = Boolean(
      firstNew && (
        firstNew.kind === 'checkpoint' ||
        firstNew.kind === 'notice' ||
        firstNew._isCompactedCheckpoint ||
        firstNew._isCompactedFoldGroup ||
        firstNew.isSystemFeedback ||
        firstNew.source === 'runtime_feedback' ||
        firstNewText.startsWith('## COMPACTED CONTEXT CHECKPOINT') ||
        firstNewText.startsWith('[SYSTEM RUNTIME NOTICE:') ||
        firstNewText.startsWith('[Earlier steps in this task (')
      )
    );
    var convWindowed = isConversationWindowed(conversation);
    var firstOld = (conversation.messages && conversation.messages[0]) ? conversation.messages[0] : null;
    var firstOldSeq = (firstOld && typeof firstOld.seq === 'number') ? firstOld.seq : 0;
    var firstNewSeq = (firstNew && typeof firstNew.seq === 'number') ? firstNew.seq : 0;
    var tailStartsAfterUiWindow = Boolean(firstOldSeq > 0 && firstNewSeq > firstOldSeq);
    var canSafelyReplaceHistory = Boolean(
      firstNew &&
      firstNew.role === 'user' &&
      !isFirstNewSynthetic &&
      !tailStartsAfterUiWindow &&
      (
        convWindowed ||
        !firstOld ||
        firstOld.role !== 'user' ||
        newMessages.length >= conversation.messages.length
      )
    );
    if (canSafelyReplaceHistory) {
      var existingToolById = {};
      var existingByMsgId = {};
      var existingBySeq = {};
      for (var oti = 0; oti < (conversation.messages || []).length; oti++) {
        var oldEntry = conversation.messages[oti];
        if (!oldEntry) continue;
        if (oldEntry.role === 'tool' && oldEntry.tool_call_id) {
          existingToolById[oldEntry.tool_call_id] = oldEntry;
        }
        if (typeof oldEntry.msgId === 'string' && oldEntry.msgId) {
          existingByMsgId[oldEntry.msgId] = oldEntry;
        }
        if (typeof oldEntry.seq === 'number' && oldEntry.seq > 0) {
          existingBySeq[oldEntry.seq] = oldEntry;
        }
      }
      var windowStartSeq = Number(conversation.windowStartSeq) || 0;
      var windowSliceStart = 0;
      var matchedWindowStart = !convWindowed || windowStartSeq <= 0;
      if (convWindowed && windowStartSeq > 0) {
        for (var ws = 0; ws < newMessages.length; ws++) {
          var wsMsg = newMessages[ws];
          if (wsMsg && typeof wsMsg.seq === 'number' && wsMsg.seq >= windowStartSeq) {
            windowSliceStart = ws;
            matchedWindowStart = true;
            break;
          }
        }
      }
      var mergedAll = [];
      for (var ma = windowSliceStart; ma < newMessages.length; ma++) {
        if (newMessages[ma] && (
          newMessages[ma].kind === 'checkpoint' ||
          newMessages[ma].kind === 'notice' ||
          newMessages[ma]._isCompactedCheckpoint ||
          newMessages[ma]._isCompactedFoldGroup ||
          newMessages[ma].isSystemFeedback ||
          newMessages[ma].source === 'runtime_feedback' ||
          String(newMessages[ma].content || '').trim().startsWith('## COMPACTED CONTEXT CHECKPOINT') ||
          String(newMessages[ma].content || '').trim().startsWith('[SYSTEM RUNTIME NOTICE:') ||
          String(newMessages[ma].content || '').trim().startsWith('[Earlier steps in this task (')
        )) {
          continue;
        }
        var nMsg = Object.assign({}, newMessages[ma]);
        var oldMsg = (nMsg.role === 'tool' && nMsg.tool_call_id && existingToolById[nMsg.tool_call_id])
          ? existingToolById[nMsg.tool_call_id]
          : ((typeof nMsg.seq === 'number' && existingBySeq[nMsg.seq]) ||
             (nMsg.msgId && existingByMsgId[nMsg.msgId]) ||
             ((conversation.messages && conversation.messages[ma - windowSliceStart]) ? conversation.messages[ma - windowSliceStart] : null));
        if (!nMsg.model) {
          nMsg.model = (oldMsg && oldMsg.model) || (nMsg.role === 'user' ? ds.state.selectedModel : '') || '';
        }
        if (!nMsg.provider) {
          nMsg.provider = (oldMsg && oldMsg.provider) || (nMsg.role === 'user' ? ds.state.selectedProvider : '') || '';
        }
        if (!nMsg.error && oldMsg && oldMsg.error) {
          nMsg.error = oldMsg.error;
        }
        if (!nMsg.thinking && oldMsg && oldMsg.thinking) {
          nMsg.thinking = oldMsg.thinking;
        }
        if (!nMsg.thinkingKey && oldMsg && oldMsg.thinkingKey) {
          nMsg.thinkingKey = oldMsg.thinkingKey;
        }
        if (!nMsg.reasoning_content && oldMsg && oldMsg.reasoning_content) {
          nMsg.reasoning_content = oldMsg.reasoning_content;
        }
        if (!nMsg.thought && oldMsg && oldMsg.thought) {
          nMsg.thought = oldMsg.thought;
        }
        if (!nMsg.reasoning && oldMsg && oldMsg.reasoning) {
          nMsg.reasoning = oldMsg.reasoning;
        }
        if (nMsg.thinkingKey && nMsg.thinking && !nMsg[nMsg.thinkingKey]) {
          nMsg[nMsg.thinkingKey] = nMsg.thinking;
        }
        if (!nMsg.media && oldMsg && oldMsg.media) {
          nMsg.media = oldMsg.media;
        }
        if (typeof nMsg.seq !== 'number' && oldMsg && typeof oldMsg.seq === 'number') {
          nMsg.seq = oldMsg.seq;
        }
        if (!nMsg.msgId && oldMsg && oldMsg.msgId) {
          nMsg.msgId = oldMsg.msgId;
        }
        ensureUiMsgId(nMsg);
        if (!nMsg.kind && oldMsg && oldMsg.kind) {
          nMsg.kind = oldMsg.kind;
        }
        pt.preserveExistingToolFields(nMsg, oldMsg);
        pt.preserveExistingAssistantFields(nMsg, oldMsg);
        mergedAll.push(nMsg);
      }
      if (mergedAll.length > 0) {
        // When host only sent a post-checkpoint tail slice on a windowed chat, keep earlier loaded UI window messages intact
        var firstMergedSeq = (mergedAll[0] && typeof mergedAll[0].seq === 'number') ? mergedAll[0].seq : 0;
        var hasPreservedOlderPrefix = Boolean(convWindowed && firstOldSeq > 0 && (firstMergedSeq > firstOldSeq || !matchedWindowStart));
        if (hasPreservedOlderPrefix) {
          var preservedPrefix = [];
          var mergedSeqSet = Object.create(null);
          var mergedMsgIdSet = Object.create(null);
          for (var mi = 0; mi < mergedAll.length; mi++) {
            if (typeof mergedAll[mi].seq === 'number' && mergedAll[mi].seq > 0) mergedSeqSet[mergedAll[mi].seq] = true;
            if (mergedAll[mi].msgId) mergedMsgIdSet[mergedAll[mi].msgId] = true;
          }
          for (var pi = 0; pi < (conversation.messages || []).length; pi++) {
            var pOld = conversation.messages[pi];
            if (!pOld) continue;
            if (typeof pOld.seq === 'number' && pOld.seq > 0 && mergedSeqSet[pOld.seq]) continue;
            if (pOld.msgId && mergedMsgIdSet[pOld.msgId]) continue;
            if (firstMergedSeq > 0 && typeof pOld.seq === 'number' && pOld.seq >= firstMergedSeq) continue;
            preservedPrefix.push(pOld);
          }
          conversation.messages = preservedPrefix.concat(mergedAll);
        } else {
          conversation.messages = mergedAll;
        }
        if (convWindowed) {
          conversation.totalMessageCount = (Number(conversation.windowStartIndex) || 0) + conversation.messages.length;
          // Send delta only for the active trailing turn so IPC stays compact
          var tailDeltaStart = conversation.messages.length - 1;
          while (tailDeltaStart > 0 && conversation.messages[tailDeltaStart] && conversation.messages[tailDeltaStart].role !== 'user') {
            tailDeltaStart--;
          }
          deltaUpserts = conversation.messages.slice(Math.max(0, tailDeltaStart));
        }
      }
    } else {
      var lastUserIdx = -1;
      var existingTailBySeq = Object.create(null);
      var existingTailByMsgId = Object.create(null);
      for (var i = conversation.messages.length - 1; i >= 0; i--) {
        if (lastUserIdx === -1 && conversation.messages[i] && conversation.messages[i].role === 'user') {
          lastUserIdx = i;
        }
        var emItem = conversation.messages[i];
        if (emItem && typeof emItem.seq === 'number' && emItem.seq > 0) {
          existingTailBySeq[emItem.seq] = { idx: i, msg: emItem };
        }
        if (emItem && emItem.msgId) {
          existingTailByMsgId[emItem.msgId] = { idx: i, msg: emItem };
        }
      }

      // If host sent a larger tail array containing earlier turns too, only consider messages from its latest user prompt onward
      var candStartIdx = 0;
      for (var lu = newMessages.length - 1; lu >= 0; lu--) {
        var luMsg = newMessages[lu];
        if (luMsg && luMsg.role === 'user' && !luMsg.isSystemFeedback && luMsg.kind !== 'notice' && luMsg.kind !== 'checkpoint') {
          candStartIdx = lu + 1;
          break;
        }
      }

      var msgsToAppend = [];
      var seenAppendSeq = Object.create(null);
      for (var k = candStartIdx; k < newMessages.length; k++) {
        var cand = newMessages[k];
        if (!cand) continue;
        if (k === 0 && cand.role === 'user') continue;
        if (cand.kind === 'checkpoint' || cand.kind === 'notice' || cand._isCompactedCheckpoint || cand._isCompactedFoldGroup || cand.isSystemFeedback || cand.source === 'runtime_feedback') continue;
        var candText = typeof cand.content === 'string' ? cand.content.trim() : '';
        if (candText.startsWith('## COMPACTED CONTEXT CHECKPOINT') || candText.startsWith('[SYSTEM RUNTIME NOTICE:') || candText.startsWith('[Earlier steps in this task (')) continue;
        if (typeof cand.seq === 'number' && cand.seq > 0) {
          if (seenAppendSeq[cand.seq]) continue;
          seenAppendSeq[cand.seq] = true;
          if (existingTailBySeq[cand.seq] && lastUserIdx !== -1 && existingTailBySeq[cand.seq].idx <= lastUserIdx) {
            continue;
          }
        }
        var prevCand = (typeof cand.seq === 'number' && existingTailBySeq[cand.seq] && existingTailBySeq[cand.seq].msg) ||
          (cand.msgId && existingTailByMsgId[cand.msgId] && existingTailByMsgId[cand.msgId].msg) ||
          null;
        var item = Object.assign({}, cand);
        ensureUiMsgId(item);
        if (!item.model) item.model = (prevCand && prevCand.model) || ds.state.selectedModel || '';
        if (!item.provider) item.provider = (prevCand && prevCand.provider) || ds.state.selectedProvider || '';
        if (item.thinkingKey && item.thinking && !item[item.thinkingKey]) {
          item[item.thinkingKey] = item.thinking;
        }
        pt.preserveExistingToolFields(item, prevCand);
        pt.preserveExistingAssistantFields(item, prevCand);
        msgsToAppend.push(item);
      }

      if (msgsToAppend.length > 0) {
        if (lastUserIdx !== -1) {
          conversation.messages = conversation.messages.slice(0, lastUserIdx + 1).concat(msgsToAppend);
        } else {
          conversation.messages = conversation.messages.concat(msgsToAppend);
        }
        deltaUpserts = msgsToAppend;
      }
    }
  }

  var assistantMsgs = [];
  for (var i = 0; i < conversation.messages.length; i++) {
    if (conversation.messages[i].role === 'assistant') {
      assistantMsgs.push(conversation.messages[i]);
    }
  }

  var thinkingCount = 0;
  for (var i = 0; i < assistantMsgs.length; i++) {
    if (assistantMsgs[i].thinking) {
      thinkingCount++;
    }
  }
  console.log('[SAVE_BATCH] After merge: total messages:', conversation.messages.length, 'assistant:', assistantMsgs.length, 'with thinking:', thinkingCount);

  if (plan !== undefined) {
    conversation.plan = plan;
  }

  conversation.updatedAt = Date.now();
  sortConversationsByRecentActivity(ds.state.conversations);
  saveConversations(convId, isConversationWindowed(conversation) ? { upsertMessages: deltaUpserts } : null);
  ds.hooks.renderSidebar();
}

// Rewind a conversation safely from a specific monotonic seq using host delta sync
export function truncateConversationFromSeq(convId, fromSeq) {
  var conversation = findConversationById(ds.state.conversations, convId);
  if (!conversation || typeof fromSeq !== 'number' || fromSeq <= 0) return;
  if (Array.isArray(conversation.messages)) {
    var kept = [];
    for (var i = 0; i < conversation.messages.length; i++) {
      var m = conversation.messages[i];
      if (!m || (typeof m.seq === 'number' && m.seq >= fromSeq)) continue;
      kept.push(m);
    }
    var totalKeptCount = (isConversationWindowed(conversation) ? (Number(conversation.windowStartIndex) || 0) : 0) + kept.length;
    if (conversation.compactCheckpoint && typeof conversation.compactCheckpoint === 'object') {
      var cpSeq = Number(conversation.compactCheckpoint.compactedUpToSeq) || 0;
      var cpIdx = Number(conversation.compactCheckpoint.compactedUpTo);
      if ((cpSeq > 0 && cpSeq >= fromSeq) || (cpSeq <= 0 && Number.isFinite(cpIdx) && cpIdx >= totalKeptCount)) {
        conversation.compactCheckpoint = null;
      }
    }
    if (conversation.v2CompactionCheckpoint && typeof conversation.v2CompactionCheckpoint === 'object') {
      var v2Seq = Number(conversation.v2CompactionCheckpoint.stepFoldUpToSeq) || 0;
      if (v2Seq <= 0 || v2Seq >= fromSeq) {
        conversation.v2CompactionCheckpoint = null;
      }
    }
    conversation.messages = kept;
    if (isConversationWindowed(conversation)) {
      conversation.totalMessageCount = totalKeptCount;
    }
  }
  conversation.updatedAt = Date.now();
  if (ds.state.isVsCode && window.VSCODE_API) {
    sendConversationDeltaToHost(conversation, null, { truncateFromSeq: Math.floor(fromSeq) });
  } else {
    saveConversations(convId);
  }
  ds.hooks.renderSidebar();
}

export function updateConversationUsage(convId, usage) {
  if (!convId || !usage) return;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === convId) {
      ds.state.conversations[i].usage = usage;
      // A token counter refresh must never resubmit an in-progress transcript.
      if (ds.state.isVsCode && window.VSCODE_API) {
        window.VSCODE_API.postMessage({ type: 'saveConversationDelta', conversationId: convId, delta: { usage } });
      } else {
        saveConversations(convId);
      }
      break;
    }
  }
}

export function updateConversationTitle(convId, title) {
  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === convId) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  if (conversation && title) {
    conversation.title = title;
    saveConversations(convId);
    ds.hooks.renderSidebar();
  }
}

export function selectDashboardConversation(id) {
  ds.hooks.selectConversation(id);
}

export function saveDashboardConversations(convs) {
  if (convs) ds.state.conversations = convs;
  saveConversations();
}
