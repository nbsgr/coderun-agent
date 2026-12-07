// conversationsController.js
// Pure controller routing saveConversations and requestConversations IPC messages to conversationsService.
// Pure functions, traditional function declarations only.

import * as cs from '../../manager/chats/conversationsService.js';

// ==========================================
// CONVERSATION SYNC CONTROLLER
// ==========================================

export function handleSaveConversations(message, extensionContext) {
  return cs.saveConversations(message, extensionContext);
}

export function handleRequestConversations(webview, extensionContext) {
  return cs.requestConversations(webview, extensionContext);
}
