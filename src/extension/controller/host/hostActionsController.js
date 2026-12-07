// hostActionsController.js
// Pure controller routing VS Code host file open, alert, external URL, and workspace queries.
// Pure functions, traditional function declarations only.

import * as hn from '../../manager/host/hostNavigationService.js';

// ==========================================
// HOST NAVIGATION & UI ALERTS CONTROLLER
// ==========================================

export function handleOpenFile(message) {
  if (!message || typeof message !== 'object' || !message.path) return;
  hn.openSafeWorkspaceFile(message.path);
}

export function handleShowAlert(message) {
  if (message && message.message) {
    hn.showHostAlert(message.message);
  }
}

export function handleOpenExternal(message) {
  if (message && message.url) {
    hn.openSafeExternalUrl(message.url);
  }
}

export function handleRequestWorkspaceFolder(webview) {
  hn.sendWorkspaceFolder(webview);
}
