// chatDialogService.js
// Displays modal confirmation prompts before deleting individual or all conversations.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';

// ==========================================
// CONVERSATION DELETE CONFIRMATION DIALOGS
// ==========================================

export function confirmDeleteConversation(message, webview, extensionContext) {
  function onConfirmDelete(res) {
    if (res === 'Delete') {
      if (extensionContext && message && message.id) {
        csa.deleteOffloadedConversationFile(extensionContext, message.id).catch(function onDelOffErr(err) {
          console.warn('[CHAT] Offloaded conversation delete cleanup warning:', err ? err.message : err);
        });
      }
      wr.postWebviewMessage(webview, { type: 'deleteConversationConfirmed', id: message.id }, '[CHAT]');
    }
  }
  vscode.window.showWarningMessage(
    'Delete this conversation?',
    { modal: true },
    'Delete'
  ).then(onConfirmDelete);
}

export function confirmClearAllConversations(webview, extensionContext) {
  function onConfirmClearAll(res) {
    if (res === 'Delete All') {
      if (extensionContext) {
        csa.clearAllOffloadedConversationFiles(extensionContext).catch(function onClrOffErr(err) {
          console.warn('[CHAT] Clear-all offloaded cleanup warning:', err ? err.message : err);
        });
      }
      wr.postWebviewMessage(webview, { type: 'clearAllConversationsConfirmed' }, '[CHAT]');
    }
  }
  vscode.window.showWarningMessage(
    'Delete ALL conversations? This cannot be undone.',
    { modal: true },
    'Delete All'
  ).then(onConfirmClearAll);
}
