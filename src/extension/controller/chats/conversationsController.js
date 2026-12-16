// conversationsController.js
// Pure controller routing saveConversations and requestConversations IPC messages to conversationsService.
// Pure functions, traditional function declarations only.

import * as sd from '../../manager/chats/stopAndDrainRuns.js';
import * as cs from '../../manager/chats/conversationsService.js';

// ==========================================
// CONVERSATION SYNC CONTROLLER
// ==========================================

export function handleSaveConversations(message, extensionContext) {
  if (message && message.immediate === true) {
    return cs.saveConversations(message, extensionContext);
  }
  cs.scheduleHostSaveConversations(message, extensionContext);
  return Promise.resolve({ ok: true, scheduled: true });
}

export function handleRequestConversations(webview, extensionContext) {
  return cs.requestConversations(webview, extensionContext);
}

export function handleRequestSingleConversation(message, webview, extensionContext) {
  var convId = message && (message.conversationId || message.id);
  return cs.loadAndSendSingleConversation(webview, extensionContext, convId);
}

export function handleSaveConversationDelta(message, webview, extensionContext) {
  return cs.saveConversationDeltaOnHost(message, webview, extensionContext);
}

export function handleRequestOlderConversationTurns(message, webview, extensionContext) {
  return cs.loadAndSendOlderTurns(message, webview, extensionContext);
}

export function handleRequestNewerConversationTurns(message, webview, extensionContext) {
  return cs.loadAndSendNewerTurns(message, webview, extensionContext);
}

export function handleRequestToolOutputBlob(message, webview, extensionContext) {
  return cs.loadAndSendToolOutputBlob(message, webview, extensionContext);
}

export function handleRenameConversation(message, extensionContext) {
  var convId = message && (message.conversationId || message.id);
  var nextTitle = message && message.title;
  return cs.renameConversationOnHost(extensionContext, convId, nextTitle);
}

export async function handleDeleteConversation(message, extensionContext) {
  var convId = message && (message.conversationId || message.id);
  if (!convId) return { ok: false };
  await sd.stopAndDrainRuns(convId);
  return cs.deleteConversationOnHost(extensionContext, convId);
}

export async function handleClearAllConversations(extensionContext) {
  await sd.stopAndDrainRuns();
  return cs.clearAllConversationsOnHost(extensionContext);
}
