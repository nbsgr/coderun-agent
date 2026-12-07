// chatCompactionService.js
// Builds local conversation compact checkpoints and notifies the webview.
// Pure functions, traditional function declarations only.

import * as cm from '../../context/session/compactionManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// CONVERSATION COMPACTION CHECKPOINT
// ==========================================

export function compactConversation(message, webview) {
  if (!message || typeof message !== 'object') return;
  var compactMessages = message.messages || [];
  var compactCheckpointNum = message.checkpointNumber || 1;
  var conversationId = message.conversationId || '';
  var previousCheckpoint = message.previousCheckpoint || null;

  if (compactMessages.length < 2) {
    wr.postWebviewMessage(webview, {
      type: 'compactError',
      error: 'Not enough messages to compact.'
    }, '[CHAT]');
    return;
  }

  try {
    var checkpoint = cm.buildCompactCheckpoint(compactMessages, compactCheckpointNum, previousCheckpoint);
    checkpoint.conversationId = conversationId;
    console.log('[CODERUN] Compact checkpoint created locally:', checkpoint.id, 'compactedUpTo:', checkpoint.compactedUpTo);
    wr.postWebviewMessage(webview, {
      type: 'compactCheckpoint',
      conversationId: conversationId,
      checkpoint: checkpoint
    }, '[CHAT]');
  } catch (compactErr) {
    console.error('[CODERUN] Compaction failed:', compactErr);
    wr.postWebviewMessage(webview, {
      type: 'compactError',
      error: 'Compaction failed: ' + compactErr.message
    }, '[CHAT]');
  }
}
