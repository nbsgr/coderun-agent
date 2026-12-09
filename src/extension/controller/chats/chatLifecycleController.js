// chatLifecycleController.js
// Pure controller routing startChat, stopChat, and compactConversation IPC messages to chat managers.
// Pure functions, traditional function declarations only.

import * as cr from '../../manager/chats/chatAgentRunner.js';
import * as cc from '../../manager/chats/chatCompactionService.js';

// ==========================================
// CHAT RUN & COMPACTION CONTROLLER
// ==========================================

export function handleStartChat(message, webview, extensionContext) {
  return cr.startChatSession(message, webview, extensionContext);
}

export function handleStopChat(message) {
  return cr.stopChatSession(message);
}

export function handleCompactConversation(message, webview, extensionContext) {
  return cc.compactConversation(message, webview, extensionContext);
}
