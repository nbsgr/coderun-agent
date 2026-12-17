// agentview-manager.js (extension side)
// Registers and manages the Webview View Provider (sidebar) and Webview Panel (tab)
// Strict traditional function declarations only

import * as vscode from 'vscode';
import { getWebviewHtml, getWebviewLocalResourceRoots } from './html-manager.js';
import { uiresponse } from '../controller/UI-controller.js';
import * as csv from '../manager/chats/conversationsService.js';

var currentWebviewView = null;
var currentWebviewPanel = null;
var activeWebviews = [];

function syncViewOpenContext() {
  var isOpen = Boolean(
    (currentWebviewPanel && currentWebviewPanel.visible !== false) ||
    (currentWebviewView && currentWebviewView.visible !== false)
  );
  try {
    vscode.commands.executeCommand('setContext', 'coderun.viewOpen', isOpen);
  } catch (_) {
    // Ignore mock environments without setContext
  }
}

export function getActiveWebview() {
  if (currentWebviewPanel && currentWebviewPanel.active) {
    return currentWebviewPanel.webview;
  }
  if (currentWebviewView && currentWebviewView.visible) {
    return currentWebviewView.webview;
  }
  if (currentWebviewPanel) {
    return currentWebviewPanel.webview;
  }
  return currentWebviewView ? currentWebviewView.webview : null;
}

export function revealChatView() {
  if (currentWebviewPanel && currentWebviewPanel.active) {
    currentWebviewPanel.reveal();
    return;
  }
  if (currentWebviewView && typeof currentWebviewView.show === 'function') {
    currentWebviewView.show(false);
    return;
  }
  vscode.commands.executeCommand('coderun.chatView.focus');
}

export function getAllActiveWebviews() {
  return activeWebviews;
}

export function broadcastToAllWebviews(message) {
  for (var i = 0; i < activeWebviews.length; i++) {
    try {
      activeWebviews[i].postMessage(message);
    } catch (e) {
      console.debug('[AGENTVIEW] Failed to post message to webview:', e ? e.message : e);
    }
  }
}

export function createAgentViewProvider(context, statusBarItem) {
  return {
    resolveWebviewView: function resolveWebviewView(webviewView) {
      handleResolveWebviewView(webviewView, context, statusBarItem);
    }
  };
}

function handleResolveWebviewView(webviewView, context, statusBarItem) {
  currentWebviewView = webviewView;
  var webview = webviewView.webview;

  // VS Code may render the current document while applying webview options.
  // Supply a script-free initial policy before enabling the dashboard.
  webview.html = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body></body></html>`;
  webview.options = {
    enableScripts: true,
    localResourceRoots: getWebviewLocalResourceRoots(context.extensionUri, context)
  };

  activeWebviews.push(webview);

  uiresponse(webviewView, context, statusBarItem);

  webview.html = getWebviewHtml(webview, context.extensionUri, context);
  syncViewOpenContext();

  if (typeof webviewView.onDidChangeVisibility === 'function') {
    webviewView.onDidChangeVisibility(function onSidebarVisibilityChange() {
      syncViewOpenContext();
    });
  }

  webviewView.onDidDispose(function onDispose() {
    csv.flushDirtyConversations(context).catch(function onViewDisposeFlushErr(err) {
      console.debug('[VIEW] Dispose flush note:', err ? err.message : err);
    });
    var idx = activeWebviews.indexOf(webview);
    if (idx !== -1) {
      activeWebviews.splice(idx, 1);
    }
    if (currentWebviewView === webviewView) {
      currentWebviewView = null;
    }
    syncViewOpenContext();
  });
}

export function createOrShowPanel(context, statusBarItem) {
  if (currentWebviewPanel) {
    currentWebviewPanel.reveal(vscode.ViewColumn.One);
    return;
  }

  var panel = vscode.window.createWebviewPanel(
    'coderunPanel',
    'CodeRun Agent',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: getWebviewLocalResourceRoots(context.extensionUri, context)
    }
  );

  currentWebviewPanel = panel;
  var webview = panel.webview;
  activeWebviews.push(webview);

  uiresponse(panel, context, statusBarItem);

  webview.html = getWebviewHtml(webview, context.extensionUri, context);
  syncViewOpenContext();

  if (typeof panel.onDidChangeViewState === 'function') {
    panel.onDidChangeViewState(function onPanelViewStateChange() {
      syncViewOpenContext();
    });
  }

  panel.onDidDispose(function onPanelDispose() {
    csv.flushDirtyConversations(context).catch(function onPanelDisposeFlushErr(err) {
      console.debug('[PANEL] Dispose flush note:', err ? err.message : err);
    });
    var idx = activeWebviews.indexOf(webview);
    if (idx !== -1) {
      activeWebviews.splice(idx, 1);
    }
    currentWebviewPanel = null;
    syncViewOpenContext();
  });
}
