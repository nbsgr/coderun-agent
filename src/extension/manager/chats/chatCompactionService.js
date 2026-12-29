// chatCompactionService.js
// Builds local or v2 conversation compact checkpoints cleanly without overwriting stored history.
// Pure functions, traditional function declarations only.

import * as wr from '../../controller/ipc/webviewResponder.js';
import * as bw from '../../context/compaction/engine/buildWireMessages.js';
import * as cf from '../../agents/config/config.js';
import * as pb from '../../agents/prompt/promptBuilder.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as mt from '../mcp/mcpToolsRegistry.js';
import * as modes from '../../tools/permissionModes.js';
import * as tr from '../../tools/toolRegistry.js';
import * as terminal from '../../tools/terminalManager.js';
import * as selection from '../../tools/registry/selectTools.js';
import * as ap from '../../providers/attachmentPolicy.js';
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

  var operationId = message.operationId || 'manual';
  function progress(active) {
    wr.postWebviewMessage(webview, { type: 'compactionProgress', conversationId, operationId, active }, '[CHAT]');
  }
  progress(true);
  // Always run unified non-destructive compaction and store checkpoint externally without mutating stored history
  try {
    if (conversationId && car.isConversationActive(conversationId)) {
      wr.postWebviewMessage(webview, {
        type: 'compactError', conversationId,
        error: 'Cannot compact while an agent run is active. Wait for completion or stop first.'
      }, '[CHAT]');
      return;
    }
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
      wr.postWebviewMessage(webview, { type: 'compactError', conversationId, error: 'Not enough messages to compact.' }, '[CHAT]');
      return;
    }
    var prevV2 = (extensionContext && conversationId) ? ccs.loadCompactionCheckpoint(extensionContext, conversationId) : null;
    var settings = cf.getConfig();
    var provider = message.provider || settings.provider;
    var cfg = await cf.getProviderConfigByName(extensionContext, provider);
    cfg.model = message.model || cfg.model;
    cfg.contextLength = Number(message.contextWindow) || 0;
    cfg.toolLoading = settings.toolLoading;
    cfg.workingCeiling = settings.workingCeiling;
    cfg.tokenSaver = settings.tokenSaver;
    cfg.inputOverrides = settings.inputCapabilities?.[provider + '/' + cfg.model];
    var manualBudget = te.resolveUnifiedCompactionBudget(cfg, {
      workingCeiling: cfg.workingCeiling, tokenSaver: cfg.tokenSaver
    }).budget;
    manualBudget.triggerTokens = 1;
    var caps = pct.resolveProviderCapabilities(provider, cfg.model, cfg);
    var system = await pb.buildMessages('', {
      previewBaseOnly: true, workspace: wc.getWorkspaceFolder(), enableTts: cfg.enableTts,
      mcpContext: mt.getMcpPromptContext(), shellName: terminal.getShellName(conversationId), platformName: terminal.getPlatformName()
    });
    var tools = selection.select(cfg, modes.visibleTools(conversationId, tr.getDefinitions({
      agentType: 'root', modelModality: 'chat', enableTts: cfg.enableTts
    })), '');
    var input = [];
    for (var messageItem of sourceMsgs) {
      if (messageItem && !messageItem.turnError) input.push(messageItem);
    }
    ap.filterHistory(input, cfg);
    if (!ccs.matchesProfile(prevV2, cfg)) prevV2 = null;
    var proj = bw.buildWireMessages(input, prevV2, manualBudget, {
      manual: true, systemPromptText: system[0].content, toolCount: tools.length, fixedTaxTokens: te.estimatePromptTokens(system, tools)
    }, null, caps);
    var saved = proj.metrics.beforeTokens - proj.metrics.afterTokens;
    var context = {
      model: cfg.model, provider, limit: manualBudget.window, budget: manualBudget.effectiveInputLimit,
      reserve: manualBudget.reserve, approximate: true, input: proj.metrics.afterTokens, output: 0,
      source: 'After compaction'
    };
    if (proj.status !== 'budget_impossible' && saved <= 0 && !car.isConversationActive(conversationId)) {
      context.source = 'Current prompt estimate';
      context.input = proj.metrics.beforeTokens;
      var reason = prevV2?.lastMetrics ? 'Already compacted. No further savings.' : 'No savings from shortening older messages. Recent exchanges are protected.';
      wr.postWebviewMessage(webview, { type: 'compactUnchanged', conversationId, context, reason }, '[CHAT]');
      return;
    }
    if (proj.status === 'budget_impossible' || !proj.nextRecord || car.isConversationActive(conversationId)) {
      var notice = proj.status === 'budget_impossible' ? 'Required context exceeds this budget. Reduce tools or select a larger model.' :
        car.isConversationActive(conversationId) ? 'Chat is busy. Wait for completion.' : 'No additional context can be reduced safely.';
      wr.postWebviewMessage(webview, { type: 'compactError', conversationId, error: notice }, '[CHAT]');
      return;
    }
    if (extensionContext && conversationId) {
      var committed = await ccs.saveCompactionCheckpoint(extensionContext, conversationId, ccs.scoped(proj.nextRecord, cfg));
      if (!committed) throw new Error('Could not save context checkpoint.');
    }
    var v2Banner = {
      isV2: true, status: proj.status, savedTokens: saved,
      id: 'v2_cp',
      frontiers: proj.nextRecord ? proj.nextRecord.frontiers : null,
      stepFoldUpToSeq: proj.nextRecord ? proj.nextRecord.stepFoldUpToSeq : 0,
      metrics: proj.metrics || null
    };
    wr.postWebviewMessage(webview, {
      type: 'compactCheckpoint',
      conversationId: conversationId,
      context, checkpoint: v2Banner
    }, '[CHAT]');
    return;
  } catch (v2Err) {
    console.error('[CODERUN] Manual compaction failed:', v2Err);
    wr.postWebviewMessage(webview, { type: 'compactError', conversationId, error: 'Compaction failed: ' + (v2Err ? v2Err.message : v2Err) }, '[CHAT]');
  } finally {
    progress(false);
  }
}
