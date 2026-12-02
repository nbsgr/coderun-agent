// modelshandler.js (extension side)
// Handles provider connectivity health checks and multi-provider model listing
// Strict traditional function declarations only

import crypto from 'node:crypto';
import * as config from '../agents/config.js';
import * as providerManager from '../providers/providerManager.js';

var HEALTH_CACHE_TTL_MS = 30000;
var healthCacheByKey = {};
var inFlightHealthByKey = {};
var activeRefreshPromise = null;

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

function hashApiKey(apiKey) {
  if (!apiKey) {
    return 'none';
  }
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 12);
}

function buildHealthCacheKey(cfg) {
  var prov = String((cfg && cfg.provider) || '');
  var url = String((cfg && cfg.baseUrl) || '').replace(/\/+$/, '');
  var apiType = String((cfg && cfg.apiType) || '');
  var keyHash = hashApiKey(cfg && cfg.apiKey);
  return prov + '|' + url + '|' + apiType + '|' + keyHash;
}

function applyStatusBar(statusBarItem, statusBarData) {
  if (!statusBarItem || !statusBarData) {
    return;
  }
  statusBarItem.text = statusBarData.text;
  statusBarItem.tooltip = statusBarData.tooltip;
}

function postHealthToWebview(webview, payload) {
  if (webview && typeof webview.postMessage === 'function' && payload) {
    webview.postMessage(payload);
  }
}

export function invalidateHealthCache(providerName) {
  if (!providerName) {
    healthCacheByKey = {};
    return;
  }
  var keys = Object.keys(healthCacheByKey);
  var prefix = String(providerName) + '|';
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(prefix) === 0) {
      delete healthCacheByKey[keys[i]];
    }
  }
}

async function resolveHealthCheckConfig(overrideConfig, extensionContext, options) {
  if (overrideConfig) {
    return overrideConfig;
  }
  if (options && options.provider) {
    var explicitProv = String(options.provider);
    if (explicitProv === 'qwen') explicitProv = 'ollama';
    return await config.getProviderConfigByName(extensionContext, explicitProv);
  }
  var activeProvider = extensionContext?.globalState.get('coderun_selected_provider', '') || '';
  if (activeProvider === 'qwen') {
    activeProvider = 'ollama';
  }
  if (activeProvider) {
    return await config.getProviderConfigByName(extensionContext, activeProvider);
  }
  return await config.getProviderConfigWithKey(extensionContext);
}

async function executeHealthCheck(cfg, cacheKey) {
  console.log('[CODERUN] Checking health for provider:', cfg.provider, 'at', cfg.baseUrl, 'model:', cfg.model);
  try {
    var provider = providerManager.createProvider(cfg);
    var models = await provider.listModels(cfg);
    if ((!models || !models.length) && cfg.model) {
      models = [{ id: cfg.model }];
    }
    var onlineResult = {
      statusBar: {
        text: '$(comment-discussion) CodeRun (Online)',
        tooltip: cfg.provider + ': ' + cfg.baseUrl + ' | Models: ' + models.length
      },
      webviewPayload: {
        type: 'healthStatus',
        online: true,
        provider: cfg.provider,
        models: models
      }
    };
    healthCacheByKey[cacheKey] = {
      timestamp: Date.now(),
      result: onlineResult
    };
    return onlineResult;
  } catch (err) {
    var errMsg = err && err.message ? err.message : String(err || 'Connection failed');
    console.error('[CODERUN] Health check failed for provider ' + cfg.provider + ' at ' + cfg.baseUrl + ':', errMsg);
    delete healthCacheByKey[cacheKey];
    var offlineResult = {
      statusBar: {
        text: '$(warning) CodeRun (Offline)',
        tooltip: 'Cannot reach ' + cfg.provider + ' at ' + cfg.baseUrl + ' - ' + errMsg
      },
      webviewPayload: {
        type: 'healthStatus',
        online: false,
        provider: cfg.provider,
        error: errMsg,
        models: []
      }
    };
    return offlineResult;
  } finally {
    delete inFlightHealthByKey[cacheKey];
  }
}

export async function checkProviderHealth(webview, overrideConfig, extensionContext, statusBarItem, options) {
  var cfg = await resolveHealthCheckConfig(overrideConfig, extensionContext, options);
  var forceRefresh = Boolean(options && options.force);

  if (!cfg.baseUrl) {
    console.error('[CODERUN] Health check skipped for provider ' + (cfg.provider || 'none') + ': No baseUrl configured');
    var noUrlResult = {
      statusBar: {
        text: '$(warning) CodeRun (No URL)',
        tooltip: 'Please configure base URL in CodeRun settings'
      },
      webviewPayload: {
        type: 'healthStatus',
        online: false,
        provider: cfg.provider || 'none',
        error: 'No base URL configured. Please set it in settings.'
      }
    };
    applyStatusBar(statusBarItem, noUrlResult.statusBar);
    postHealthToWebview(webview, noUrlResult.webviewPayload);
    return noUrlResult;
  }

  if (config.needsApiKey(cfg.provider) && !cfg.apiKey) {
    console.error('[CODERUN] Health check skipped for provider ' + cfg.provider + ': API key required but not set');
    var noKeyResult = {
      statusBar: {
        text: '$(warning) CodeRun (No API Key)',
        tooltip: 'Please set API key in CodeRun settings'
      },
      webviewPayload: {
        type: 'healthStatus',
        online: false,
        provider: cfg.provider || 'none',
        error: 'API key required. Please enter your API key in settings and click Save.',
        models: []
      }
    };
    applyStatusBar(statusBarItem, noKeyResult.statusBar);
    postHealthToWebview(webview, noKeyResult.webviewPayload);
    return noKeyResult;
  }

  var cacheKey = buildHealthCacheKey(cfg);
  if (!forceRefresh) {
    var cached = healthCacheByKey[cacheKey];
    if (cached && (Date.now() - cached.timestamp) < HEALTH_CACHE_TTL_MS) {
      applyStatusBar(statusBarItem, cached.result.statusBar);
      postHealthToWebview(webview, cached.result.webviewPayload);
      return cached.result;
    }
    if (inFlightHealthByKey[cacheKey]) {
      var coalesced = await inFlightHealthByKey[cacheKey];
      applyStatusBar(statusBarItem, coalesced.statusBar);
      postHealthToWebview(webview, coalesced.webviewPayload);
      return coalesced;
    }
  }

  var pendingCheck = executeHealthCheck(cfg, cacheKey);
  inFlightHealthByKey[cacheKey] = pendingCheck;
  var result = await pendingCheck;
  applyStatusBar(statusBarItem, result.statusBar);
  postHealthToWebview(webview, result.webviewPayload);
  return result;
}

async function checkOneSavedProvider(webview, provName, extensionContext, statusBarItem, options) {
  try {
    var provCfg = await config.getProviderConfigByName(extensionContext, provName);
    return await checkProviderHealth(webview, provCfg, extensionContext, statusBarItem, options);
  } catch (err) {
    console.error('[CODERUN] Failed refreshing provider ' + provName + ':', err && err.message ? err.message : String(err || 'Unknown error'));
    return null;
  }
}

function replayRefreshPayloads(webview, payloads) {
  if (!webview || typeof webview.postMessage !== 'function') {
    return;
  }
  for (var i = 0; i < payloads.length; i++) {
    if (payloads[i] && payloads[i].webviewPayload) {
      webview.postMessage(payloads[i].webviewPayload);
    }
  }
  webview.postMessage({ type: 'modelsRefreshComplete' });
}

async function executeRefreshAllProviderModels(webview, extensionContext, statusBarItem, forceRefresh) {
  var checkOptions = forceRefresh ? { force: true } : undefined;
  var collectedPayloads = [];
  try {
    var allConfigs = config.getAllProviderConfigs(extensionContext);
    var providerKeys = resolveRefreshTargetProviders(allConfigs);
    var activeProvider = resolveActiveProviderName(extensionContext);

    if (!providerKeys.length) {
      var singleRes = await checkProviderHealth(webview, null, extensionContext, statusBarItem, checkOptions);
      if (singleRes) {
        collectedPayloads.push(singleRes);
      }
      return collectedPayloads;
    }

    var promises = [];
    for (var i = 0; i < providerKeys.length; i++) {
      var targetStatusBar = providerKeys[i] === activeProvider ? statusBarItem : null;
      promises.push(checkOneSavedProvider(webview, providerKeys[i], extensionContext, targetStatusBar, checkOptions));
    }
    if (activeProvider && !hasProviderEntry(providerKeys, activeProvider)) {
      promises.push(checkProviderHealth(webview, null, extensionContext, statusBarItem, checkOptions));
    }
    var settled = await Promise.allSettled(promises);
    for (var j = 0; j < settled.length; j++) {
      if (settled[j].status === 'fulfilled' && settled[j].value) {
        collectedPayloads.push(settled[j].value);
      }
    }
    return collectedPayloads;
  } finally {
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({ type: 'modelsRefreshComplete' });
    }
  }
}

export async function refreshAllProviderModels(webview, extensionContext, statusBarItem, options) {
  var forceRefresh = Boolean(options && options.force);
  if (!forceRefresh && activeRefreshPromise) {
    var sharedPayloads = await activeRefreshPromise;
    replayRefreshPayloads(webview, sharedPayloads);
    return sharedPayloads;
  }
  var runPromise = executeRefreshAllProviderModels(webview, extensionContext, statusBarItem, forceRefresh);
  activeRefreshPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (activeRefreshPromise === runPromise) {
      activeRefreshPromise = null;
    }
  }
}
