// conversationsController.js
// Pure controller routing saveConversations and requestConversations IPC messages to conversationsService.
// Pure functions, traditional function declarations only.

import * as cs from '../../manager/chats/conversationsService.js';
import * as inbox from '../../manager/chats/inbox.js';

export function handleInbox(ctx) {
  return inbox.route(ctx, cs.loadCanonicalConversationForRange);
}

// ==========================================
// CONVERSATION SYNC CONTROLLER
// ==========================================

export async function handleSaveConversations(message, extensionContext, webview) {
  if (message && message.immediate === true) {
    var result = await cs.saveConversations(message, extensionContext);
    cs.reportSnapshotResult(webview, result);
    return result;
  }
  cs.scheduleHostSaveConversations(message, extensionContext, undefined, webview);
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

export function handleToolDetails(message, webview, context) {
  return cs.loadToolDetails(message, webview, context);
}

export function handleRequestToolOutputBlob(message, webview, extensionContext) {
  return cs.loadAndSendToolOutputBlob(message, webview, extensionContext);
}

export async function handleRenameConversation(message, extensionContext, webview) {
  var convId = message && (message.conversationId || message.id);
  var nextTitle = message && message.title;
  var result = await cs.renameConversationOnHost(extensionContext, convId, nextTitle);
  cs.reportSnapshotResult(webview, result);
  return result;
}

export async function handleDeleteConversation(message, extensionContext, webview) {
  var convId = message && (message.conversationId || message.id);
  if (!convId) return { ok: false };
  return cs.removeAndReport(extensionContext, webview, convId);
}

export async function handleClearAllConversations(extensionContext, webview) {
  return cs.removeAndReport(extensionContext, webview, null);
}
