// UI-controller.js (extension side)
// Main IPC message entrypoint attaching webview listeners and delegating to routeRegistry.
// Pure functions, traditional function declarations only. Zero business logic, zero vscode imports.

import * as rr from './ipc/routeRegistry.js';

// ==========================================
// WEBVIEW IPC LISTENER ATTACHMENT
// ==========================================

export function uiresponse(webviewView, context, statusBarItem) {
  console.log('[CODERUN] Message listener attached to webviewView');
  var webview = webviewView.webview || webviewView;
  webview.onDidReceiveMessage(function onMessage(message) {
    ondidreceivemessage(message, webview, context, statusBarItem);
  });
}

function ondidreceivemessage(message, webview, context, statusBarItem) {
  if (!message || typeof message !== 'object') {
    return;
  }
  console.log('[CODERUN] Routing UI message:', message.type || message.command || message.id);
  rr.dispatchUiMessage(message, webview, context, statusBarItem);
}
