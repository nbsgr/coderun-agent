// webviewReadyController.js
// Pure controller forwarding webviewReady IPC signal to chat bootstrap manager.
// Pure functions, traditional function declarations only.

import * as cb from '../../manager/chats/chatBootstrapService.js';

// ==========================================
// WEBVIEW READY CONTROLLER
// ==========================================

export function handleWebviewReady(webview, extensionContext, statusBarItem, preferredActiveId) {
  return cb.initializeWebviewState(webview, extensionContext, statusBarItem, preferredActiveId);
}
