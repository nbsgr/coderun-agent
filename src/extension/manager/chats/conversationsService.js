// conversationsService.js
// Coordinates saving and loading conversation histories with webview media URI resolution.
// Pure functions, traditional function declarations only.

import * as cs from '../../repository/chats/conversationStore.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// CONVERSATION SYNC SERVICE
// ==========================================

export async function saveConversations(message, extensionContext) {
  if (message && message.conversations && extensionContext) {
    try {
      await cs.saveStoredConversations(extensionContext, message.conversations);
    } catch (e) {
      console.error('[CODERUN] Failed to save conversations:', e ? e.message : e);
    }
  }
}

export function requestConversations(webview, extensionContext) {
  if (!extensionContext) {
    wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
    return;
  }
  try {
    var stored = cs.loadStoredConversations(extensionContext);
    var selectedModel = sm.getSelectedModel(extensionContext);
    var selectedProvider = sm.getSelectedProvider(extensionContext);
    var storedWithWebviewUris = mu.convertStoredConversationsToWebviewUris(webview, stored);
    wr.postWebviewMessage(webview, {
      type: 'loadConversations',
      conversations: storedWithWebviewUris,
      selectedModel: selectedModel,
      selectedProvider: selectedProvider
    }, '[CHAT]');
  } catch (e) {
    console.debug('[CHAT] Error loading stored conversations:', e ? e.message : e);
    wr.postWebviewMessage(webview, { type: 'loadConversations', conversations: '[]', selectedModel: '', selectedProvider: '' }, '[CHAT]');
  }
}
