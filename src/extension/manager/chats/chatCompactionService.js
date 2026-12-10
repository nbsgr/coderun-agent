// chatCompactionService.js
// Builds local or v2 conversation compact checkpoints cleanly without overwriting stored history.
// Pure functions, traditional function declarations only.

import * as wr from '../../controller/ipc/webviewResponder.js';
import * as bw from '../../context/compaction/engine/buildWireMessages.js';
import * as rmb from '../../context/compaction/budget/resolveModelBudget.js';
import * as pct from '../../providers/capabilities/providerCapsTable.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as te from '../agent/tokenEstimator.js';
import * as car from './chatAgentRunner.js';

// ==========================================
// CONVERSATION COMPACTION CHECKPOINT
// ==========================================

export async function compactConversation(message, webview, extensionContext) {
  if (!message || typeof message !== 'object') return;
  var compactMessages = message.messages || [];
  var conversationId = message.conversationId || '';

  // Guard manual compaction when an agent loop is currently active on this conversation (R5)
  if (conversationId && car.isConversationActive(conversationId)) {
    wr.postWebviewMessage(webview, {
      type: 'compactError',
      error: 'Cannot compact while an agent run is active. Wait for completion or stop first.'
    }, '[CHAT]');
    return;
  }

  // Always run unified non-destructive compaction and store checkpoint externally without mutating stored history
  try {
    var sourceMsgs = compactMessages;
    if (extensionContext && conversationId) {
      var singleOffloaded = await csa.loadSingleOffloadedConversation(extensionContext, conversationId, { hydrateBlobs: true });
      if (singleOffloaded && Array.isArray(singleOffloaded.messages) && singleOffloaded.messages.length > 0) {
        sourceMsgs = singleOffloaded.messages;
      } else {
        var rawAll = await csa.loadStoredConversationsUnified(extensionContext);
        var list = JSON.parse(rawAll || '[]');
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === conversationId && Array.isArray(list[i].messages) && list[i].messages.length > 0) {
            sourceMsgs = list[i].messages;
            break;
          }
        }
      }
    }
    if (!sourceMsgs || sourceMsgs.length < 2) {
      wr.postWebviewMessage(webview, { type: 'compactError', error: 'Not enough messages to compact.' }, '[CHAT]');
      return;
    }
    var prevV2 = (extensionContext && conversationId) ? ccs.loadCompactionCheckpoint(extensionContext, conversationId) : null;
    var windowLim = te.getExtensionModelInputLimit(message.model || '', { contextLength: Number(message.contextWindow) || 0 });
    var manualBudget = rmb.resolveModelBudget({ window: windowLim, modelName: message.model || '' });
    // Lower triggerTokens to 1 on explicit manual compaction so user action compacts even below 80%
    manualBudget.triggerTokens = 1;
    var caps = pct.resolveProviderCapabilities(message.provider || '', message.model || '', null);
    var proj = bw.buildWireMessages(sourceMsgs, prevV2, manualBudget, { systemPromptText: '', fixedTaxTokens: 500 }, null, caps);
    if (extensionContext && conversationId && proj.nextRecord) {
      await ccs.saveCompactionCheckpoint(extensionContext, conversationId, proj.nextRecord);
    }
    var v2Banner = {
      isV2: true,
      id: 'v2_cp',
      frontiers: proj.nextRecord ? proj.nextRecord.frontiers : null,
      stepFoldUpToSeq: proj.nextRecord ? proj.nextRecord.stepFoldUpToSeq : 0,
      metrics: proj.metrics || null
    };
    wr.postWebviewMessage(webview, {
      type: 'compactCheckpoint',
      conversationId: conversationId,
      checkpoint: v2Banner
    }, '[CHAT]');
    return;
  } catch (v2Err) {
    console.error('[CODERUN] Manual compaction failed:', v2Err);
    wr.postWebviewMessage(webview, { type: 'compactError', error: 'Compaction failed: ' + (v2Err ? v2Err.message : v2Err) }, '[CHAT]');
    return;
  }
}
