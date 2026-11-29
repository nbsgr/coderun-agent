// modelshandler.js (extension side)
// Handles provider connectivity health checks and multi-provider model listing
// Strict traditional function declarations only

import * as config from '../agents/config.js';
import * as providerManager from '../providers/providerManager.js';

var isRefreshingModels = false;

function resolveActiveProviderName(extensionContext) {
  var selected = '';
  if (extensionContext && extensionContext.globalState) {
    selected = extensionContext.globalState.get('coderun_selected_provider', '') || '';
  }
  if (selected === 'qwen') {
    return 'ollama';
  }
  if (selected) {
    return selected;
  }
  var baseCfg = config.getConfig();
  return (baseCfg && baseCfg.provider) ? baseCfg.provider : 'ollama';
}

function hasProviderEntry(providerList, targetName) {
  for (var i = 0; i < providerList.length; i++) {
    if (providerList[i] === targetName) {
      return true;
    }
  }
  return false;
}

function resolveRefreshTargetProviders(allConfigs) {
  var rawKeys = Object.keys(allConfigs || {});
  var keys = [];
  for (var i = 0; i < rawKeys.length; i++) {
    if (rawKeys[i] && rawKeys[i] !== 'qwen') {
      keys.push(rawKeys[i]);
    }
  }
  return keys;
}

export async function checkProviderHealth(webview, overrideConfig, extensionContext, statusBarItem) {
  var cfg = overrideConfig;
  if (!cfg) {
    var activeProvider = extensionContext?.globalState.get('coderun_selected_provider', '') || '';
    if (activeProvider) {
      cfg = await config.getProviderConfigByName(extensionContext, activeProvider);
    } else {
      cfg = await config.getProviderConfigWithKey(extensionContext);
    }
  }
  console.log('[CODERUN] Checking health for provider:', cfg.provider, 'at', cfg.baseUrl, 'model:', cfg.model);

  if (!cfg.baseUrl) {
    console.error('[CODERUN] Health check skipped for provider ' + (cfg.provider || 'none') + ': No baseUrl configured');
    if (statusBarItem) {
      statusBarItem.text = '$(warning) CodeRun (No URL)';
      statusBarItem.tooltip = 'Please configure base URL in CodeRun settings';
    }
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'healthStatus',
        online: false,
        provider: cfg.provider || 'none',
        error: 'No base URL configured. Please set it in settings.'
      });
    }
    return;
  }

  if (config.needsApiKey(cfg.provider) && !cfg.apiKey) {
    console.error('[CODERUN] Health check skipped for provider ' + cfg.provider + ': API key required but not set');
    if (statusBarItem) {
      statusBarItem.text = '$(warning) CodeRun (No API Key)';
      statusBarItem.tooltip = 'Please set API key in CodeRun settings';
    }
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'healthStatus',
        online: false,
        provider: cfg.provider || 'none',
        error: 'API key required. Please enter your API key in settings and click Save.',
        models: []
      });
    }
    return;
  }

  try {
    var provider = providerManager.createProvider(cfg);
    var models = await provider.listModels(cfg);

    if (statusBarItem) {
      statusBarItem.text = '$(comment-discussion) CodeRun (Online)';
      statusBarItem.tooltip = cfg.provider + ': ' + cfg.baseUrl + ' | Models: ' + models.length;
    }

    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'healthStatus',
        online: true,
        provider: cfg.provider,
        models: models
      });
    }
  } catch (err) {
    console.error('[CODERUN] Health check failed for provider ' + cfg.provider + ' at ' + cfg.baseUrl + ':', err.message);
    if (statusBarItem) {
      statusBarItem.text = '$(warning) CodeRun (Offline)';
      statusBarItem.tooltip = 'Cannot reach ' + cfg.provider + ' at ' + cfg.baseUrl + ' - ' + err.message;
    }

    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'healthStatus',
        online: false,
        provider: cfg.provider,
        error: err.message,
        models: []
      });
    }
  }
}

async function checkOneSavedProvider(webview, provName, extensionContext, statusBarItem) {
  try {
    var provCfg = await config.getProviderConfigByName(extensionContext, provName);
    await checkProviderHealth(webview, provCfg, extensionContext, statusBarItem);
  } catch (err) {
    console.error('[CODERUN] Failed refreshing provider ' + provName + ':', err.message);
  }
}

export async function refreshAllProviderModels(webview, extensionContext, statusBarItem) {
  if (isRefreshingModels) {
    return;
  }
  isRefreshingModels = true;
  try {
    var allConfigs = config.getAllProviderConfigs(extensionContext);
    var providerKeys = resolveRefreshTargetProviders(allConfigs);
    var activeProvider = resolveActiveProviderName(extensionContext);

    if (!providerKeys.length) {
      await checkProviderHealth(webview, null, extensionContext, statusBarItem);
      return;
    }

    var promises = [];
    for (var i = 0; i < providerKeys.length; i++) {
      var targetStatusBar = providerKeys[i] === activeProvider ? statusBarItem : null;
      promises.push(checkOneSavedProvider(webview, providerKeys[i], extensionContext, targetStatusBar));
    }
    if (activeProvider && !hasProviderEntry(providerKeys, activeProvider)) {
      promises.push(checkProviderHealth(webview, null, extensionContext, statusBarItem));
    }
    await Promise.allSettled(promises);
  } finally {
    isRefreshingModels = false;
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({ type: 'modelsRefreshComplete' });
    }
  }
}
