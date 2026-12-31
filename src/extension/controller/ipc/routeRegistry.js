import * as intelligence from '../../manager/models/intelligence.js';
import * as hk from '../hooks/hooksController.js';
// routeRegistry.js
// Open/Closed IPC message route registry dispatching webview messages to feature controllers.
// Pure functions, traditional function declarations only. Zero direct vscode imports.

import * as wc from '../chats/webviewReadyController.js';
import * as cl from '../chats/chatLifecycleController.js';
import * as delivery from '../../manager/terminal/terminalDelivery.js';
import * as cc from '../chats/conversationsController.js';
import * as cd from '../chats/confirmDialogController.js';
import * as sc from '../settings/settingsController.js';
import * as rc from '../settings/credentialsController.js';
import * as hc from '../models/healthController.js';
import * as ms from '../models/modelSelectionController.js';
import * as dc from '../diffs/diffController.js';
import * as uc from '../checkpoints/undoController.js';
import * as tc from '../traces/traceController.js';
import * as sb from '../subagents/subagentController.js';
import * as mc from '../media/mediaController.js';
import * as m1 from '../mcp/mcpServerController.js';
import * as m2 from '../mcp/mcpToolsController.js';
import * as rl from '../rules/rulesController.js';
import * as bc from '../browser/browserController.js';
import * as pc from '../permissions/permissionController.js';
import * as qc from '../questions/questionController.js';
import * as tm from '../terminal/terminalController.js';
import * as ha from '../host/hostActionsController.js';
import * as baseUsage from '../../manager/agent/baseUsage.js';
import * as conversion from '../../manager/chats/attachmentConversion.js';
import * as speech from '../../manager/dictation/transcribeAttachment.js';
import * as dt from '../dictation/dictationController.js';
import * as tt from '../tts/ttsController.js';
import * as sh from '../shortcuts/shortcutsController.js';
import * as wr from './webviewResponder.js';

// ==========================================
// IPC ROUTE DISPATCH TABLE
// ==========================================

function routeWebviewReady(ctx) {
  var preferredId = ctx.message && ctx.message.activeConversationId ? String(ctx.message.activeConversationId) : '';
  wc.handleWebviewReady(ctx.webview, ctx.context, ctx.statusBarItem, preferredId);
}

function routeGetSettings(ctx) {
  sc.sendCurrentSettings(ctx.webview, ctx.context);
}

function routeStartChat(ctx) {
  cl.handleStartChat(ctx.message, ctx.webview, ctx.context);
}

function routeStopChat(ctx) {
  cl.handleStopChat(ctx.message);
}

function routeQuestionResponse(ctx) {
  qc.handleQuestionResponse(ctx.message);
}

function routePermissionMode(ctx) {
  pc.handlePermissionMode(ctx.message, ctx.webview);
}

function routePermissionResponse(ctx) {
  pc.handlePermissionResponse(ctx.message, ctx.webview);
}

function routeClearPermissionDecision(ctx) {
  pc.handleClearPermissionDecision(ctx.message, ctx.webview);
}

function routeShowAlert(ctx) {
  ha.handleShowAlert(ctx.message);
}

function routeConfirmDelete(ctx) {
  cd.handleConfirmDelete(ctx.message, ctx.webview, ctx.context);
}

function routeConfirmClearAll(ctx) {
  cd.handleConfirmClearAll(ctx.webview, ctx.context);
}

function routeRunInTerminal(ctx) {
  tm.handleRunInTerminal(ctx.message);
}

function routeRequestWorkspaceFolder(ctx) {
  ha.handleRequestWorkspaceFolder(ctx.webview);
}

function routeSaveConversations(ctx) {
  return cc.handleSaveConversations(ctx.message, ctx.context, ctx.webview);
}

function routeRequestSingleConversation(ctx) {
  cc.handleRequestSingleConversation(ctx.message, ctx.webview, ctx.context);
}

function routeSaveConversationDelta(ctx) {
  cc.handleSaveConversationDelta(ctx.message, ctx.webview, ctx.context);
}

function routeRequestOlderConversationTurns(ctx) {
  cc.handleRequestOlderConversationTurns(ctx.message, ctx.webview, ctx.context);
}

function routeRequestNewerConversationTurns(ctx) {
  cc.handleRequestNewerConversationTurns(ctx.message, ctx.webview, ctx.context);
}

function routeTerminalDelivery(ctx) {
  delivery.setDelivery(ctx.webview, ctx.message);
}

function routeToolDetails(ctx) {
  return cc.handleToolDetails(ctx.message, ctx.webview, ctx.context);
}

function routeRequestToolOutputBlob(ctx) {
  cc.handleRequestToolOutputBlob(ctx.message, ctx.webview, ctx.context);
}

function routeRenameConversation(ctx) {
  return cc.handleRenameConversation(ctx.message, ctx.context, ctx.webview);
}

function routeDeleteConversation(ctx) {
  return cc.handleDeleteConversation(ctx.message, ctx.context, ctx.webview);
}

function routeClearAllConversations(ctx) {
  return cc.handleClearAllConversations(ctx.context, ctx.webview);
}

function routeCompactConversation(ctx) {
  cl.handleCompactConversation(ctx.message, ctx.webview, ctx.context);
}

function routeSaveTrace(ctx) {
  tc.handleSaveTrace(ctx.message, ctx.context);
}

function routeGetTraces(ctx) {
  tc.handleGetTraces(ctx.message, ctx.webview, ctx.context);
}

function routeGetSubagents(ctx) {
  sb.handleGetSubagents(ctx.message, ctx.webview, ctx.context);
}

function routeGetSubagentTraces(ctx) {
  tc.handleGetSubagentTraces(ctx.message, ctx.webview, ctx.context);
}

function routePauseSubagent(ctx) {
  sb.handlePauseSubagent(ctx.message);
}

function routeResumeSubagent(ctx) {
  sb.handleResumeSubagent(ctx.message);
}

function routeStopSubagent(ctx) {
  sb.handleStopSubagent(ctx.message);
}

function routeSaveMediaToWorkspace(ctx) {
  mc.handleSaveMediaToWorkspace(ctx.message, ctx.webview, ctx.context);
}

function routeGetMediaData(ctx) {
  mc.handleGetMediaData(ctx.message, ctx.webview, ctx.context);
}

function routeOpenMediaImage(ctx) {
  return mc.handleOpenMediaImage(ctx.message, ctx.context);
}

function routeSaveSelectedModel(ctx) {
  ms.handleSaveSelectedModel(ctx.message, ctx.webview, ctx.context);
}

function routeSavePinnedModels(ctx) {
  ms.handleSavePinnedModels(ctx.message, ctx.context);
}

function routeSaveSettings(ctx) {
  sc.handleSaveSettings(ctx.message, ctx.webview, ctx.context, ctx.statusBarItem);
}

function routeSaveApiKey(ctx) {
  rc.handleSaveApiKey(ctx.message, ctx.webview, ctx.context, ctx.statusBarItem);
}

function routeRemoveProviderConfig(ctx) {
  rc.handleRemoveProviderConfig(ctx.message, ctx.webview, ctx.context, ctx.statusBarItem);
}

function routeRequestConversations(ctx) {
  cc.handleRequestConversations(ctx.webview, ctx.context);
}

function routeCheckHealth(ctx) {
  hc.checkProviderHealth(ctx.webview, null, ctx.context, ctx.statusBarItem, {
    force: Boolean(ctx.message.force),
    provider: ctx.message.provider ? String(ctx.message.provider) : ''
  });
}

function routeRefreshAllModels(ctx) {
  hc.refreshAllProviderModels(ctx.webview, ctx.context, ctx.statusBarItem, {
    force: Boolean(ctx.message && ctx.message.force)
  });
}

function routeOpenFile(ctx) {
  ha.handleOpenFile(ctx.message);
}

function routeUndoFile(ctx) {
  uc.handleUndoFile(ctx.message, ctx.webview);
}

function routeUndoCheckpoint(ctx) {
  uc.handleUndoCheckpoint(ctx.message, ctx.webview);
}

function routeAcceptDiff(ctx) {
  dc.handleAcceptDiff(ctx.message, ctx.webview);
}

function routeAcceptAllDiffs(ctx) {
  dc.handleAcceptAllDiffs(ctx.message, ctx.webview);
}

function routeRejectDiff(ctx) {
  dc.handleRejectDiff(ctx.message, ctx.webview);
}

function routeRejectAllDiffs(ctx) {
  dc.handleRejectAllDiffs(ctx.message, ctx.webview);
}

function routeOpenDiffEditor(ctx) {
  dc.handleOpenDiffEditor(ctx.message);
}

function routeLoadRules(ctx) {
  rl.handleLoadRules(ctx.message, ctx.webview);
}

function routeSaveRules(ctx) {
  rl.handleSaveRules(ctx.message, ctx.webview);
}

function routeLoadMcpServers(ctx) {
  m1.handleLoadMcpServers(ctx.message, ctx.webview);
}

function routeAddMcpServer(ctx) {
  m1.handleAddMcpServer(ctx.message, ctx.webview);
}

function routeRemoveMcpServer(ctx) {
  m1.handleRemoveMcpServer(ctx.message, ctx.webview);
}

function routeToggleMcpServer(ctx) {
  m1.handleToggleMcpServer(ctx.message, ctx.webview);
}

function routeToggleMcpTool(ctx) {
  m2.handleToggleMcpTool(ctx.message, ctx.webview);
}

function routeToggleBuiltinTool(ctx) {
  m2.handleToggleBuiltinTool(ctx.message, ctx.webview);
}

function routeToggleAllBuiltinTools(ctx) {
  m2.handleToggleAllBuiltinTools(ctx.message, ctx.webview);
}

function routeRefreshMcpServer(ctx) {
  m1.handleRefreshMcpServer(ctx.message, ctx.webview);
}

function routeOpenVscodeBrowser(ctx) {
  function postBrowserMsg(data) {
    wr.postWebviewMessage(ctx.webview, data, '[BROWSER]');
  }
  bc.handleOpenBrowser(ctx.message, postBrowserMsg);
}

function routeGetVscodeBrowserState(ctx) {
  function postBrowserMsg(data) {
    wr.postWebviewMessage(ctx.webview, data, '[BROWSER]');
  }
  bc.handleGetBrowserState(ctx.message, postBrowserMsg);
}

function routeStartDictation(ctx) {
  dt.handleStartDictation(ctx.message, ctx.webview, ctx.context);
}

function routeStopDictation(ctx) {
  dt.handleStopDictation(ctx.webview);
}

function routeGetSttState(ctx) {
  dt.handleGetSttState(ctx.webview, ctx.context);
}

function routeToggleStt(ctx) {
  dt.handleToggleStt(ctx.message, ctx.webview, ctx.context);
}

function routePrepareSttModel(ctx) {
  return dt.handlePrepareSttModel(ctx.webview, ctx.context, { engine: ctx.message.engine });
}

function routeGetTtsState(ctx) {
  tt.sendTtsState(ctx.webview);
}

function routeToggleTts(ctx) {
  tt.handleToggleTts(ctx.message, ctx.webview);
}

function routeMuteCurrentSpeech(ctx) {
  tt.handleMuteCurrentSpeech(ctx.message, ctx.webview);
}

function routeStopSpeech(ctx) {
  tt.handleStopSpeech(ctx.message, ctx.webview);
}

function routeOpenExternal(ctx) {
  ha.handleOpenExternal(ctx.message);
}

function routeLoadKeybindings(ctx) {
  sh.handleLoadKeybindings(ctx.webview, ctx.context);
}

function routeSaveKeybindings(ctx) {
  sh.handleSaveKeybindings(ctx.message, ctx.webview, ctx.context);
}

function routeResetKeybindings(ctx) {
  sh.handleResetKeybindings(ctx.message, ctx.webview, ctx.context);
}

function routeClearMcpMemory(ctx) {
  m1.handleClearMcpMemory(ctx.message, ctx.webview);
}

var IPC_ROUTE_TABLE = {
  branchConversation: branching.branch,
  inbox: inbox.route,
  composerAction: routeComposerAction,
  webviewReady: routeWebviewReady,
  getSettings: routeGetSettings,
  loadSettings: routeGetSettings,
  startChat: routeStartChat,
  stopChat: routeStopChat,
  questionResponse: routeQuestionResponse,
  hookDashboard: hk.handle,
  permissionMode: routePermissionMode,
  permissionResponse: routePermissionResponse,
  clearPermissionDecision: routeClearPermissionDecision,
  showAlert: routeShowAlert,
  confirmDelete: routeConfirmDelete,
  confirmClearAll: routeConfirmClearAll,
  runInTerminal: routeRunInTerminal,
  terminalCommand: routeRunInTerminal,
  requestWorkspaceFolder: routeRequestWorkspaceFolder,
  saveConversations: routeSaveConversations,
  saveConversationDelta: routeSaveConversationDelta,
  requestSingleConversation: routeRequestSingleConversation,
  requestOlderConversationTurns: routeRequestOlderConversationTurns,
  requestNewerConversationTurns: routeRequestNewerConversationTurns,
  terminalDelivery: routeTerminalDelivery,
  requestToolDetails: routeToolDetails,
  requestToolOutputBlob: routeRequestToolOutputBlob,
  renameConversation: routeRenameConversation,
  deleteConversation: routeDeleteConversation,
  clearAllConversations: routeClearAllConversations,
  compactConversation: routeCompactConversation,
  saveTrace: routeSaveTrace,
  getTraces: routeGetTraces,
  getSubagents: routeGetSubagents,
  getSubagentTraces: routeGetSubagentTraces,
  pauseSubagent: routePauseSubagent,
  resumeSubagent: routeResumeSubagent,
  stopSubagent: routeStopSubagent,
  saveMediaToWorkspace: routeSaveMediaToWorkspace,
  getMediaData: routeGetMediaData,
  openMediaImage: routeOpenMediaImage,
  saveSelectedModel: routeSaveSelectedModel,
  savePinnedModels: routeSavePinnedModels,
  saveSettings: routeSaveSettings,
  saveApiKey: routeSaveApiKey,
  removeProviderConfig: routeRemoveProviderConfig,
  requestConversations: routeRequestConversations,
  checkHealth: routeCheckHealth,
  refreshAllModels: routeRefreshAllModels,
  openFile: routeOpenFile,
  undoFile: routeUndoFile,
  undoCheckpoint: routeUndoCheckpoint,
  acceptDiff: routeAcceptDiff,
  acceptAllDiffs: routeAcceptAllDiffs,
  rejectDiff: routeRejectDiff,
  rejectAllDiffs: routeRejectAllDiffs,
  openDiffEditor: routeOpenDiffEditor,
  loadRules: routeLoadRules,
  saveRules: routeSaveRules,
  loadMcpServers: routeLoadMcpServers,
  addMcpServer: routeAddMcpServer,
  removeMcpServer: routeRemoveMcpServer,
  toggleMcpServer: routeToggleMcpServer,
  toggleMcpTool: routeToggleMcpTool,
  toggleBuiltinTool: routeToggleBuiltinTool,
  toggleAllBuiltinTools: routeToggleAllBuiltinTools,
  refreshMcpServer: routeRefreshMcpServer,
  openVscodeBrowser: routeOpenVscodeBrowser,
  getVscodeBrowserState: routeGetVscodeBrowserState,
  startDictation: routeStartDictation,
  stopDictation: routeStopDictation,
  getBaseUsage: baseUsage.handleBaseUsage,
  modelIntelligence: intelligence.handle,
  convertAttachment: conversion.convert,
  transcribeAttachment: speech.handleTranscription,
  getSttState: routeGetSttState,
  toggleStt: routeToggleStt,
  prepareSttModel: routePrepareSttModel,
  getTtsState: routeGetTtsState,
  toggleTts: routeToggleTts,
  muteCurrentSpeech: routeMuteCurrentSpeech,
  stopSpeech: routeStopSpeech,
  openExternal: routeOpenExternal,
  loadKeybindings: routeLoadKeybindings,
  saveKeybindings: routeSaveKeybindings,
  resetKeybindings: routeResetKeybindings,
  clearMcpMemory: routeClearMcpMemory
};

import * as branching from '../../manager/chats/branching.js';
import * as inbox from '../../manager/chats/inbox.js';
import * as composer from '../../manager/chats/composerContext.js';
import * as composerRunner from '../../manager/chats/chatAgentRunner.js';

async function routeComposerAction(ctx) {
  var message = ctx.message;
  var reply = { type: 'composerReply', conversationId: message.conversationId, request: message.request };
  try {
    var root = composerRunner.resolveTrustedWorkspace();
    if (root) root = composerRunner.resolveTrustedWorkspace(message.workspace);
    if (message.menu) reply.menu = await composer.menu(root);
    else reply.item = await composer.choose(root, message, ctx.context);
  } catch (error) { reply.error = error.message; }
  ctx.webview.postMessage(reply);
}

export function getRegisteredRoutes() {
  return IPC_ROUTE_TABLE;
}

export function dispatchUiMessage(message, webview, context, statusBarItem) {
  if (!message || typeof message !== 'object') {
    return false;
  }
  var msgType = message.type || message.command || message.id;
  if (!msgType) {
    return false;
  }
  var handler = Object.prototype.hasOwnProperty.call(IPC_ROUTE_TABLE, msgType)
    ? IPC_ROUTE_TABLE[msgType]
    : null;
  if (typeof handler !== 'function') {
    console.log('[CODERUN] Unknown message type:', msgType);
    return false;
  }
  handler({
    message: message,
    webview: webview,
    context: context,
    statusBarItem: statusBarItem
  });
  return true;
}
