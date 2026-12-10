// chatBootstrapService.js
// Initializes and pushes initial workspace, conversation, settings, MCP, TTS, and model state on webviewReady.
// Pure functions, traditional function declarations only.

import * as wc from '../../context/workspace/workspaceContext.js';
import * as pm from '../../tools/permissions.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as mm from '../../mcp/mcpManager.js';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as csv from './conversationsService.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as pms from '../../repository/models/pinnedModelsStore.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as cm from './conversationSchemaMigrator.js';
import * as csr from './conversationStatusReconciler.js';
import * as lsh from './liveStatusHooks.js';
import * as rs from '../settings/readSettingsService.js';
import * as pr from '../models/providerRefreshService.js';
import * as km from '../keybindingsManager.js';
import * as ts from '../tts/ttsControlService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// WEBVIEW INITIAL STATE BOOTSTRAP
// ==========================================

function onInitialModelRefreshError(err) {
  console.error('[CHAT] Failed initial model refresh on webviewReady:', err ? err.message : err);
}

async function bootstrapConversationsTask(webview, extensionContext) {
  try {
    var idxState = extensionContext && extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var stored = '[]';
    if (idxState && idxState.mode === 'file_offloaded') {
      stored = await csa.loadStoredConversationsUnified(extensionContext);
    } else {
      stored = cs.loadStoredConversations(extensionContext);
      if (cm.needsSchemaMigration(stored) && extensionContext && extensionContext.globalStorageUri) {
        var migState = await cm.migrateStoredConversationsWithBackup(extensionContext);
        if (migState && migState.payload) {
          stored = migState.payload;
        }
      }
    }
    var migrated = cm.migrateConversationsPayload(stored);
    var reconciled = csr.reconcileOrphanedToolStatuses(migrated, lsh.getLiveConversationHooks());
    var withBanners = csv.attachExternalV2CheckpointBanners(reconciled, extensionContext);
    var selectedModel = sm.getSelectedModel(extensionContext);
    var selectedProvider = sm.getSelectedProvider(extensionContext);
    var pinnedModels = pms.getPinnedModels(extensionContext);
    var storedWithWebviewUris = mu.convertStoredConversationsToWebviewUris(webview, withBanners);
    wr.postWebviewMessage(webview, {
      type: 'loadConversations',
      conversations: storedWithWebviewUris,
      selectedModel: selectedModel,
      selectedProvider: selectedProvider
    }, '[CHAT]');
    var subCounts = sb.getSubagentCountsByParent ? sb.getSubagentCountsByParent() : {};
    wr.postWebviewMessage(webview, { type: 'subagentCountsLoaded', counts: subCounts }, '[CHAT]');
    wr.postWebviewMessage(webview, { type: 'loadPinnedModels', pinnedModels: pinnedModels }, '[CHAT]');
    wr.postWebviewMessage(webview, {
      type: 'permissionState',
      decisions: pm.listAlwaysDecisions()
    }, '[CHAT]');
  } catch (e) {
    console.error('[CHAT] Failed to send initial conversation state to webview:', e ? e.message : e);
    wr.postWebviewMessage(webview, {
      type: 'loadConversations',
      conversations: '[]',
      selectedModel: sm.getSelectedModel(extensionContext),
      selectedProvider: sm.getSelectedProvider(extensionContext)
    }, '[CHAT]');
  }
}

async function bootstrapSettingsTask(webview, extensionContext) {
  try {
    await rs.sendCurrentSettings(webview, extensionContext);
  } catch (e) {
    console.error('[CHAT] Failed to send initial settings to webview:', e ? e.message : e);
  }
}

function bootstrapKeybindingsAndTtsTask(webview, extensionContext) {
  try {
    var kbPayload = km.getKeybindingsPayload(extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsLoaded',
      bindings: kbPayload.bindings,
      prefs: kbPayload.prefs,
      defaults: kbPayload.defaults,
      defaultPrefs: kbPayload.defaultPrefs,
      catalog: kbPayload.catalog
    }, '[CHAT]');
    ts.sendTtsState(webview);
  } catch (e) {
    console.error('[CHAT] Failed to send keybindings/TTS state to webview:', e ? e.message : e);
  }
}

async function bootstrapMcpTask(webview) {
  try {
    var initialMcpServers = await mm.getServersSummary();
    var initialBuiltinTools = mm.getBuiltinAgentTools();
    wr.postWebviewMessage(webview, {
      type: 'mcpServersLoaded',
      servers: initialMcpServers,
      builtinAgentTools: initialBuiltinTools
    }, '[CHAT]');
  } catch (e) {
    console.error('[CHAT] Failed to send initial MCP data to webview:', e ? e.message : e);
  }
}

export async function initializeWebviewState(webview, extensionContext, statusBarItem) {
  var wsFolder = wc.getWorkspaceFolder();
  wr.postWebviewMessage(webview, { type: 'workspaceFolder', path: wsFolder }, '[CHAT]');

  // Launch keybindings/TTS, settings/API keys, MCP servers, and conversations in parallel so none block the UI
  bootstrapKeybindingsAndTtsTask(webview, extensionContext);
  pr.refreshAllProviderModels(webview, extensionContext, statusBarItem).catch(onInitialModelRefreshError);

  await Promise.allSettled([
    bootstrapSettingsTask(webview, extensionContext),
    bootstrapMcpTask(webview),
    bootstrapConversationsTask(webview, extensionContext)
  ]);
}
