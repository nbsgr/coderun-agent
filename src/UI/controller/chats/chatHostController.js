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
    var diffStat = message.result && message.result.success ? 'accepted' : 'rejected';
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
    ck.applyCompactCheckpointMessage(message, window._activeChatCtx);
  }

  if (message.type === 'compactError') {
    var cBtnErr = document.querySelector('#cr-compact-btn');
    if (cBtnErr) {
      cBtnErr.disabled = false;
      cBtnErr.textContent = '📦 Compact Conversation';
    }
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
