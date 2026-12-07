// confirmDialogController.js
// Pure controller routing confirmDelete and confirmClearAll IPC messages to chatDialogService.
// Pure functions, traditional function declarations only.

import * as cd from '../../manager/chats/chatDialogService.js';

// ==========================================
// CONFIRMATION DIALOG CONTROLLER
// ==========================================

export function handleConfirmDelete(message, webview) {
  return cd.confirmDeleteConversation(message, webview);
}

export function handleConfirmClearAll(webview) {
  return cd.confirmClearAllConversations(webview);
}
