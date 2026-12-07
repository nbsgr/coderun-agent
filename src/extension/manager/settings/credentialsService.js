// credentialsService.js
// Manages API key updates and provider configuration removal in secret/global stores.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as hc from '../models/healthCache.js';
import * as hs from '../models/healthService.js';
import * as rs from './readSettingsService.js';

// ==========================================
// PROVIDER CREDENTIALS MANAGEMENT
// ==========================================

export async function saveApiKey(message, webview, extensionContext, statusBarItem) {
  if (!message || message.apiKey === undefined || !extensionContext) {
    return;
  }
  var targetProvider = message.provider || cf.getConfig().provider;
  if (message.apiKey === '') {
    await cf.deleteApiKey(extensionContext, targetProvider);
  } else {
    await cf.setApiKey(extensionContext, message.apiKey, targetProvider);
  }
  await rs.sendCurrentSettings(webview, extensionContext);
  hc.invalidateHealthCache(targetProvider);
  var targetCfg = await cf.getProviderConfigByName(extensionContext, targetProvider);
  await hs.checkProviderHealth(webview, targetCfg, extensionContext, statusBarItem, { force: true });
}

export async function removeProviderConfig(message, webview, extensionContext, statusBarItem) {
  if (!message || !message.provider || !extensionContext) {
    return;
  }
  await cf.deleteProviderConfig(extensionContext, message.provider);
  await cf.deleteApiKey(extensionContext, message.provider);
  if (sm.getSelectedProvider(extensionContext) === message.provider) {
    await sm.setSelectedProvider(extensionContext, '');
    await sm.setSelectedModel(extensionContext, '');
  }
  hc.invalidateHealthCache(message.provider);
  await rs.sendCurrentSettings(webview, extensionContext);
  await hs.checkProviderHealth(webview, null, extensionContext, statusBarItem, { force: true });
}
