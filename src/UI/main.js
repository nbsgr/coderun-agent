// main.js
// Unified ES module bootstrap for the CodeRun VS Code Webview frontend.
// Pure functions, traditional function declarations only.

import './manager/shared/webviewShared.js';
import './manager/chats/markdownRenderer.js';
import './manager/media/chatMediaManager.js';
import './manager/voiceMedia/chatDictationManager.js';
import './manager/voiceMedia/chatTtsManager.js';

import * as hc from './controller/host-controller.js';
import * as dh from './controller/dashboard/dashboardHostController.js';
import * as ch from './controller/chats/chatHostController.js';
import * as sc from './controller/shortcuts/shortcutsController.js';
import * as sr from './manager/shortcuts/shortcutsRegistry.js';
import * as sp from './manager/shortcuts/shortcutsPanel.js';

import * as sbStore from './manager/subagents/subagentStorage.js';
import * as sbCards from './manager/subagents/subagentCards.js';
import * as sbPanel from './manager/subagents/subagentPanelView.js';

import * as ds from './manager/dashboard/dashboardState.js';
import * as cs from './manager/dashboard/conversationStore.js';
import * as sbThreads from './manager/dashboard/sidebarThreads.js';
import * as ps from './manager/settings/providerSettings.js';
import * as sl from './manager/dashboard/shellLayout.js';
import * as dm from './manager/media/dashboardMediaActions.js';
import * as tv from './manager/traces/tracesView.js';
import * as tz from './manager/traces/subagentTracesView.js';
import * as sv from './manager/subagents/dashboardSubagentsView.js';

import * as cx from './manager/chats/chatContextState.js';
import * as cv from './manager/chats/chatViewManager.js';
import * as ck from './manager/diffs/checkpointRenderer.js';
import * as df from './manager/diffs/diffCardRenderer.js';

// ==========================================
// WEBVIEW GLOBAL INTEROP & UNIFIED BOOTSTRAP
// ==========================================

function bindWebviewGlobals() {
  if (typeof window === 'undefined') return;

  var subagentPanelApi = Object.assign({}, sbStore, sbCards, sbPanel);
  window.SubagentPanel = subagentPanelApi;
  window.CODERUN_SHORTCUTS = {
    manager: sr,
    handler: sc,
    panel: sp,
    mountShortcutsPanel: sp.mountShortcutsPanel,
    applyShortcutHints: sr.applyShortcutHints,
    handleGlobalKeyDown: sc.handleGlobalKeyDown
  };
  window.CODERUN_UI_MODULES = {
    subscribeToHostMessages: hc.subscribeToHostMessages,
    SubagentPanel: subagentPanelApi,
    ShortcutsManager: sr,
    ShortcutsHandler: sc,
    ShortcutsPanel: sp
  };

  window.getModelContextWindow = ds.getModelContextWindow;
  window.loadConversationsFromExtension = cs.loadConversationsFromExtension;
  window.setDashboardWorkspace = ps.setDashboardWorkspace;
  window.applyVscodeSettings = ps.applyVscodeSettings;
  window.renderDashboard = sl.renderDashboard;
  window.switchDashboardSubView = sl.switchSubView;
  window.renderSubagentsView = sv.renderSubagentsView;
  window.renderSubagentTracesView = tz.renderSubagentTracesView;
  window.handleSubagentEvent = sv.handleSubagentEvent;
  window.createNewChat = sbThreads.createNewChat;
  window.toggleSidebar = sbThreads.toggleSidebar;
  window.performDeleteConversation = sbThreads.performDelete;
  window.performClearAllConversations = sbThreads.performClearAll;
  window.updateAgentTimeline = sl.updateAgentTimelineStub;
  window.clearAgentTimeline = sl.clearAgentTimelineStub;
  window.appendTerminalLine = sl.appendTerminalLineStub;
  window.forwardTerminalEvent = sl.forwardTerminalEventStub;
  window.getDashboardModel = ds.getDashboardModel;
  window.getDashboardProvider = ds.getDashboardProvider;
  window.getDashboardWorkspace = ds.getDashboardWorkspace;
  window.getDashboardBaseUrl = ds.getDashboardBaseUrl;
  window.getDashboardAlwaysDecisions = ds.getDashboardAlwaysDecisions;
  window.saveConversationMessage = cs.saveConversationMessage;
  window.saveConversationMessageBatch = cs.saveConversationMessageBatch;
  window.updateConversationUsage = cs.updateConversationUsage;
  window.updateConversationTitle = cs.updateConversationTitle;
  window.webviewAlert = ds.webviewAlert;
  window.formatMediaTime = dm.formatMediaTime;
  window.initAllVideoPlayers = dm.initAllVideoPlayers;
  window.getDashboardActiveConversationId = ds.getDashboardActiveConversationId;
  window.selectDashboardConversation = cs.selectDashboardConversation;
  window.getDashboardConversations = ds.getDashboardConversations;
  window.saveDashboardConversations = cs.saveDashboardConversations;
  window.saveDashboardConversationById = cs.saveConversations;
  window.truncateConversationFromSeq = cs.truncateConversationFromSeq;
  window.renderDashboardTraces = tv.renderTracesView;

  window.markSubagentCheckpointUndone = ck.markSubagentCheckpointUndone;
  window.updateActionsBarStatus = ck.updateActionsBarStatus;
  window.saveSubagentDiff = ck.saveSubagentDiff;
  window.updateSubagentDiffStatus = ck.updateSubagentDiffStatus;
  window.setSubagentDiffCheckpoint = ck.setSubagentDiffCheckpoint;
  window.setDiffCardStatus = df.setDiffCardStatus;
  window.renderChatSpace = cv.renderChatSpace;
  window.refreshActiveChatUsage = cv.refreshActiveChatUsage;
  window.requestMediaData = cx.requestChatMediaData;
}

export function bootstrapWebview() {
  hc.registerresponses();
  sc.registerShortcutListener();

  sl.registerDashboardHooks();
  cv.registerChatHooks();
  bindWebviewGlobals();
  dm.registerDashboardMediaListeners();

  dh.registerDashboardHostController();
  ch.registerChatHostController();

  if (typeof document !== 'undefined') {
    var rootEl = document.getElementById('app');
    if (rootEl) {
      sl.renderDashboard(rootEl);
      sr.applyShortcutHints(document);
    }
  }
}
