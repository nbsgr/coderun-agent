// healthController.js
// Pure controller routing checkHealth and refreshAllModels IPC messages to model health managers.
// Pure functions, traditional function declarations only.

import * as hs from '../../manager/models/healthService.js';
import * as pr from '../../manager/models/providerRefreshService.js';

// ==========================================
// MODEL HEALTH & REFRESH CONTROLLER
// ==========================================

export function checkProviderHealth(webview, overrideConfig, extensionContext, statusBarItem, options) {
  return hs.checkProviderHealth(webview, overrideConfig, extensionContext, statusBarItem, options);
}

export function refreshAllProviderModels(webview, extensionContext, statusBarItem, options) {
  return pr.refreshAllProviderModels(webview, extensionContext, statusBarItem, options);
}
