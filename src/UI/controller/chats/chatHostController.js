import * as hp from '../../manager/hooks/hookProgress.js';
import * as compact from '../../manager/chats/compactionStatus.js';
import * as meter from '../../manager/chats/contextUsage.js';
// chatHostController.js
// Subscribes to extension host IPC messages and dispatches chat lifecycle notifications.
// Pure functions, traditional function declarations only.

import * as cx from '../../manager/chats/chatContextState.js';
import * as ck from '../../manager/diffs/checkpointRenderer.js';

// ==========================================
// CHAT HOST IPC CONTROLLER
// ==========================================

export function handleWindowMessage(event) {
  var message = event.data || {};
  var ev = message.type === 'agentEvent' ? message.event : message;
  if (ev?.type === 'hook_status') return hp.receive(ev);
  if (ev?.type === 'compactionProgress') {
    compact.update(ev, window._chatCtxRegistry?.[ev.conversationId] || window._activeChatCtx);
    return;
  }
  if (ev?.type === 'usage' && ev.agentType === 'subagent') {
    var id = ev.rootSessionId || ev.parentSessionId;
    var chat = window._chatCtxRegistry?.[id];
    if (!chat && window._activeChatCtx?.convId === id) chat = window._activeChatCtx;
    var conversation = chat?.conversation;
    if (!conversation && id) {
      for (var item of window.getDashboardConversations?.() || []) {
        if (item.id === id) conversation = item;
      }
    }
    if (chat || conversation) {
      var usage = meter.addChild(chat?.S?.sessionUsage || conversation?.usage || {}, ev);
      if (conversation) conversation.usage = usage;
      if (chat?.S) {
        chat.S.sessionUsage = usage;
        cx.updateUsageDisplay(chat, usage);
      }
      if (ev.requestComplete) window.updateConversationUsage?.(id, usage);
    }
    return;
  }
  if (message.type === "agentEvent" && window.activeChatStreamCallback) {
    window.activeChatStreamCallback(message.event);
  }

  if (
    !window.CODERUN_HOST_CONTROLLER_ACTIVE && (
      message.type === 'sttState' ||
      message.type === 'dictationStatus' ||
      message.type === 'dictationPartial' ||
      message.type === 'dictationFinal' ||
      message.type === 'dictationError'
    )
  ) {
    if (typeof window.handleDictationMessage === 'function') {
      window.handleDictationMessage(message);
    }
  }

  if (message.type === 'diffResult' && message.diffId) {
    var diffStat = message.result?.success && message.result.status !== 'rejected' ? (message.result.partial ? 'partial' : 'accepted') : 'rejected';
    var allDiffCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + cx.escapeAttrVal(message.diffId) + '"]');
    for (var dci = 0; dci < allDiffCards.length; dci++) {
      if (typeof window.setDiffCardStatus === 'function') {
        window.setDiffCardStatus(allDiffCards[dci], diffStat);
      }
    }
    if (typeof ck.updateSubagentDiffStatus === 'function') {
      ck.updateSubagentDiffStatus(message.sessionId, message.diffId, diffStat);
    }
    if (typeof window.refreshActiveAgentControls === 'function') {
      window.refreshActiveAgentControls();
    }
  }

  if (message.type === 'diffAllResult' && message.results) {
    for (var dr = 0; dr < message.results.length; dr++) {
      var r = message.results[dr];
      if (r.diffId) {
        var rStat = r.success ? 'accepted' : 'rejected';
        var allDiffCards2 = document.querySelectorAll('.cr-diff-card[data-diff-id="' + cx.escapeAttrVal(r.diffId) + '"]');
        for (var dci2 = 0; dci2 < allDiffCards2.length; dci2++) {
          if (typeof window.setDiffCardStatus === 'function') {
            window.setDiffCardStatus(allDiffCards2[dci2], rStat);
          }
        }
        if (typeof ck.updateSubagentDiffStatus === 'function') {
          ck.updateSubagentDiffStatus(message.sessionId, r.diffId, rStat);
        }
      }
    }
    if (typeof window.refreshActiveAgentControls === 'function') {
      window.refreshActiveAgentControls();
    }
  }

  if (message.type === 'undoCheckpointResult' && (message.filePath || message.checkpointId)) {
    if (window.updateActionsBarStatus) {
      window.updateActionsBarStatus(message.filePath || '', message.success ? 'Restored' : 'Failed', message.checkpointId);
    }
  }

  if (message.type === 'compactCheckpoint' && message.checkpoint) {
    ck.applyCompactCheckpointMessage(message, window._chatCtxRegistry?.[message.conversationId] || window._activeChatCtx);
  }

  if (message.type === 'compactError' || message.type === 'compactUnchanged') {
    var target = window._chatCtxRegistry?.[message.conversationId] || window._activeChatCtx;
    if (message.conversationId && target?.convId !== message.conversationId) return;
    var root = target?.container || document;
    var hint = root.querySelector('.cr-compact-result');
    if (message.context && target?.S) {
      target.S.sessionUsage = { ...target.S.sessionUsage, currentContext: message.context };
      cx.updateUsageDisplay(target, target.S.sessionUsage);
    }
    if (hint) hint.textContent = message.reason || message.error || 'Could not compact this conversation.';
  }

  if (message.type === 'mediaDataResult') {
    if (message.success && message.dataUri) {
      var cleanTarget = String(message.path || '').split('?')[0].split('#')[0];
      var targetBase = cleanTarget.split('/').pop().split('\\').pop();
      var nextPendingMedia = [];
      for (var pmi = 0; pmi < cx.pendingChatMediaImages.length; pmi++) {
        var pItem = cx.pendingChatMediaImages[pmi];
        if (!pItem || !pItem.element || (pItem.element.isConnected === false)) {
          continue;
        }
        var itemClean = String(pItem.src || '').split('?')[0].split('#')[0];
        var itemBase = itemClean.split('/').pop().split('\\').pop();
        if (itemClean === cleanTarget || itemBase === targetBase || (message.resolvedPath && itemClean.indexOf(targetBase) !== -1)) {
          if (pItem.element.tagName === 'IMG') {
            pItem.element.src = message.dataUri;
          } else if (pItem.element.tagName === 'VIDEO') {
            pItem.element.src = message.dataUri;
            pItem.element.load();
          }
        } else {
          nextPendingMedia.push(pItem);
        }
      }
      cx.pendingChatMediaImages = nextPendingMedia;
      var allImgs = document.querySelectorAll('img[data-media-raw-src], img[data-media-src], video[data-media-raw-src], video[data-media-src]');
      for (var ai = 0; ai < allImgs.length; ai++) {
        var el = allImgs[ai];
        var elSrc = el.dataset.mediaRawSrc || el.dataset.mediaSrc || el.getAttribute('src') || '';
        var elClean = elSrc.split('?')[0].split('#')[0];
        var elBase = elClean.split('/').pop().split('\\').pop();
        if (elBase && (elBase === targetBase || elClean === cleanTarget)) {
          if (el.tagName === 'IMG') {
            el.src = message.dataUri;
          } else if (el.tagName === 'VIDEO') {
            el.src = message.dataUri;
            el.load();
          }
        }
      }
    }
  }
}

export function onHostChatMessage(message) {
  handleWindowMessage({ data: message });
}

export function registerChatHostController() {
  if (typeof window === "undefined") return;
  if (typeof window.subscribeToHostMessages === "function") {
    window.subscribeToHostMessages(onHostChatMessage);
  } else {
    window.addEventListener("message", handleWindowMessage);
  }
  if (typeof window.getDashboardActiveConversationId === "function") {
    var activeId = window.getDashboardActiveConversationId();
    if (activeId && typeof window.selectDashboardConversation === "function") {
      window.selectDashboardConversation(activeId);
    }
  }
}
