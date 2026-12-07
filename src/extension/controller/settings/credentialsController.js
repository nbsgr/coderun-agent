// credentialsController.js
// Pure controller routing saveApiKey and removeProviderConfig IPC messages to credentialsService.
// Pure functions, traditional function declarations only.

import * as cs from '../../manager/settings/credentialsService.js';

// ==========================================
// CREDENTIALS CONTROLLER
// ==========================================

export function handleSaveApiKey(message, webview, extensionContext, statusBarItem) {
  return cs.saveApiKey(message, webview, extensionContext, statusBarItem);
}

export function handleRemoveProviderConfig(message, webview, extensionContext, statusBarItem) {
  return cs.removeProviderConfig(message, webview, extensionContext, statusBarItem);
}
