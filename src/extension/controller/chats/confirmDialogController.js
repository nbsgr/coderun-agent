// confirmDialogController.js
// Pure controller routing confirmDelete and confirmClearAll IPC messages to chatDialogService.
// Pure functions, traditional function declarations only.

import * as cd from '../../manager/chats/chatDialogService.js';

// ==========================================
// CONFIRMATION DIALOG CONTROLLER
// ==========================================

export function handleConfirmDelete(message, webview, extensionContext) {
  return cd.confirmDeleteConversation(message, webview, extensionContext);
}

export function handleConfirmClearAll(webview, extensionContext) {
  return cd.confirmClearAllConversations(webview, extensionContext);
}
