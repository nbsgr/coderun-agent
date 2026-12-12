// historySync.js
// Extracts sanitized UI messages from agent message arrays and emits chat_history_update events.
// Pure functions, traditional function declarations only.

import * as uh from './uiHistoryMirrorService.js';

// ==========================================
// CONVERSATION HISTORY UI SYNC
// ==========================================

function extractCleanUiMessagesWithRefs(messages, sessionCtx) {
  var convMsgs = [];
  var sourceRefs = [];
  var isPartialContext = Boolean(sessionCtx && (sessionCtx.contextCompacted || sessionCtx.contextEvicted));
  for (var i = 0; i < messages.length; i++) {
    var rawMsg = messages[i];
    if (!rawMsg || rawMsg.role === 'system' || rawMsg._isPreFlightNotice) continue;
    if (rawMsg.kind === 'notice' || rawMsg.isSystemFeedback || rawMsg.source === 'runtime_feedback' || rawMsg._isCompactedFoldGroup) continue;
    var rawText = typeof rawMsg.content === 'string' ? rawMsg.content : '';
    if (rawText.startsWith('[SYSTEM RUNTIME NOTICE:') || rawText.trim().startsWith('[Earlier steps in this task (')) {
      isPartialContext = true;
      continue;
    }
    if (rawMsg.kind === 'checkpoint' || rawMsg._isCompactedCheckpoint || rawText.startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
      if (rawMsg._hasCompactedCheckpointPrefix && typeof rawMsg._originalUserContent === 'string') {
        var restored = Object.assign({}, rawMsg, { content: rawMsg._originalUserContent });
        delete restored._hasCompactedCheckpointPrefix;
        delete restored._originalUserContent;
        delete restored._isCompactedCheckpoint;
        convMsgs.push(restored);
        sourceRefs.push(rawMsg);
      } else {
        isPartialContext = true;
      }
      continue;
    }
    convMsgs.push(Object.assign({}, rawMsg));
    sourceRefs.push(rawMsg);
  }
  if (isPartialContext && convMsgs.length > 0) {
    var lastRealUserIdx = -1;
    for (var u = convMsgs.length - 1; u >= 0; u--) {
      if (convMsgs[u] && convMsgs[u].role === 'user') {
        lastRealUserIdx = u;
        break;
      }
    }
    if (lastRealUserIdx !== -1) {
      convMsgs = convMsgs.slice(lastRealUserIdx + 1);
      sourceRefs = sourceRefs.slice(lastRealUserIdx + 1);
    } else if (convMsgs[0] && convMsgs[0].role === 'user') {
      convMsgs = convMsgs.slice(1);
      sourceRefs = sourceRefs.slice(1);
    }
  }
  return { convMsgs: convMsgs, sourceRefs: sourceRefs };
}

export function extractCleanUiMessagesForSync(messages, sessionCtx) {
  return extractCleanUiMessagesWithRefs(messages, sessionCtx).convMsgs;
}

export function forwardHistoryUpdate(messages, initialLength, sendEvent, sessionCtx, config) {
  try {
    var extracted = extractCleanUiMessagesWithRefs(messages, sessionCtx);
    var convMsgs = extracted.convMsgs;
    if (sessionCtx) {
      convMsgs = uh.syncImmutableUiHistory(sessionCtx, convMsgs, extracted.sourceRefs);
    }
    for (var i = 0; i < convMsgs.length; i++) {
      var m = convMsgs[i];
      if (!m.model && config && config.model) m.model = config.model;
      if (!m.provider && config && config.provider) m.provider = config.provider;
      if (m._isHistoricalCompactedStub) delete m._isHistoricalCompactedStub;
    }
    if (convMsgs.length === 0) return;
    sendEvent({
      type: 'chat_history_update',
      messages: convMsgs,
      plan: sessionCtx && sessionCtx.plan
    });
  } catch (syncErr) {
    console.debug('[AGENT LOOP] History sync skipped:', syncErr ? syncErr.message : syncErr);
  }
}

export function hasPriorThinkingInTurn(msgList) {
  if (!msgList || !msgList.length) return false;
  for (var i = msgList.length - 1; i >= 0; i--) {
    var m = msgList[i];
    if (m && m.role === 'user') break;
    if (m && m.role === 'assistant' && (m.thinking || m.reasoning_content || m.thought || m.reasoning)) {
      return true;
    }
  }
  return false;
}
