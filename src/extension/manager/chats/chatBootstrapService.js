// chatBootstrapService.js
// Initializes and pushes initial workspace, conversation, settings, MCP, TTS, and model state on webviewReady.
// Pure functions, traditional function declarations only.

import * as wc from '../../context/workspace/workspaceContext.js';
import * as pm from '../../tools/permissions.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as mm from '../../mcp/mcpManager.js';
import * as cs from '../../repository/chats/conversationStore.js';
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

export async function initializeWebviewState(webview, extensionContext, statusBarItem) {
  var wsFolder = wc.getWorkspaceFolder();
  wr.postWebviewMessage(webview, { type: 'workspaceFolder', path: wsFolder }, '[CHAT]');
  try {
    var stored = cs.loadStoredConversations(extensionContext);
    var migrated = cm.migrateConversationsPayload(stored);
    var reconciled = csr.reconcileOrphanedToolStatuses(migrated, lsh.getLiveConversationHooks());
    var selectedModel = sm.getSelectedModel(extensionContext);
    var selectedProvider = sm.getSelectedProvider(extensionContext);
    var pinnedModels = pms.getPinnedModels(extensionContext);
    var storedWithWebviewUris = mu.convertStoredConversationsToWebviewUris(webview, reconciled);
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
  }
  try {
    await rs.sendCurrentSettings(webview, extensionContext);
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
    var initialMcpServers = await mm.getServersSummary();
    var initialBuiltinTools = mm.getBuiltinAgentTools();
    wr.postWebviewMessage(webview, {
      type: 'mcpServersLoaded',
      servers: initialMcpServers,
      builtinAgentTools: initialBuiltinTools
    }, '[CHAT]');
    pr.refreshAllProviderModels(webview, extensionContext, statusBarItem).catch(onInitialModelRefreshError);
  } catch (e) {
    console.error('[CHAT] Failed to send initial settings/MCP data to webview:', e ? e.message : e);
  }
}
