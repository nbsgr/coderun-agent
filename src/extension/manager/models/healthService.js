// healthService.js
// Executes provider health checks and status bar / webview status updates.
// Pure functions, traditional function declarations only.

import * as mf from '../../providers/modelDiscoveryFailure.js';
import * as cf from '../../agents/config/config.js';
import * as inputs from '../../providers/inputCapabilities.js';
import * as pm from '../../providers/providerManager.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as hc from './healthCache.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// PROVIDER CONNECTIVITY & HEALTH CHECK
// ==========================================

function applyStatusBar(statusBarItem, statusBarData) {
  if (!statusBarItem || !statusBarData) {
    return;
  }
  statusBarItem.text = statusBarData.text;
  statusBarItem.tooltip = statusBarData.tooltip;
}

async function resolveHealthCheckConfig(overrideConfig, extensionContext, options) {
  if (overrideConfig) {
    return overrideConfig;
  }
  if (options && options.provider) {
    var explicitProv = String(options.provider);
    if (explicitProv === 'qwen') explicitProv = 'ollama';
    return await cf.getProviderConfigByName(extensionContext, explicitProv);
  }
  var activeProvider = sm.getSelectedProvider(extensionContext);
  if (activeProvider === 'qwen') {
    activeProvider = 'ollama';
  }
  if (activeProvider) {
    return await cf.getProviderConfigByName(extensionContext, activeProvider);
  }
  return await cf.getProviderConfigWithKey(extensionContext);
}

function safeProviderName(provider) {
  var name = String(provider || 'unknown').split(':')[0];
  return /^[a-z0-9_-]{1,32}$/i.test(name) ? name : 'custom';
}

async function executeHealthCheck(cfg, force) {
  try {
    var provider = pm.createProvider(cfg);
    var report = { force };
    var bedrock = cfg.provider === 'bedrock';
    var models = bedrock ? await provider.listModels(cfg, report) : await provider.listModels(cfg);
    if ((!models || !models.length) && cfg.model && !bedrock) {
      models = [{ id: cfg.model }];
    }
    for (var i = 0; i < models.length; i++) {
      if (typeof models[i] === 'string') models[i] = { id: models[i] };
    }
    await inputs.registerModels(cfg, models);
    var onlineResult = {
      statusBar: {
        text: '$(comment-discussion) CodeRun (Online)',
        tooltip: cfg.provider + ': ' + cfg.baseUrl + ' | Models: ' + models.length
      },
      webviewPayload: {
        type: 'healthStatus',
        online: true,
        provider: cfg.provider,
        models: models,
        ...(bedrock ? { hiddenModels: report.hidden, discoveryWarnings: report.warnings, availabilityExpires: report.expires } : {})
      }
    };
    return onlineResult;
  } catch (err) {
    var errMsg = err && err.message ? err.message : String(err || 'Connection failed');
    // Endpoint paths, query strings and SDK errors can contain credentials or account IDs.
    console.error('[CODERUN] Provider health check failed', safeProviderName(cfg.provider), mf.modelDiscoveryFailure(err));
    return {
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
  }
}

var latestRequest = new Map();
var requestNumber = 0;

// Capture order before reading credentials. A slow secret lookup cannot supersede a newer selection.
export async function checkProviderHealth(webview, overrideConfig, extensionContext, statusBarItem, options) {
  if (options?.isCurrent && !options.isCurrent()) return null;
  var ticket = ++requestNumber;
  var requested = overrideConfig?.provider || options?.provider || sm.getSelectedProvider(extensionContext) || cf.getConfig().provider;
  if (requested === 'qwen') requested = 'ollama';
  // Reserve forced refreshes immediately, including while the credential store is locked.
  if (options?.force && requested) {
    latestRequest.set(requested, ticket);
    hc.invalidateHealthCache(requested);
  }
  var cfg = await resolveHealthCheckConfig(overrideConfig, extensionContext, options);
  if (options?.isCurrent && !options.isCurrent()) return null;
  if (ticket < latestRequest.get(cfg.provider)) return null;
  latestRequest.set(cfg.provider, ticket);
  var forceRefresh = Boolean(options && options.force);

  if (forceRefresh && cfg.provider && cfg.provider !== requested) hc.invalidateHealthCache(cfg.provider);
  if (!cfg.baseUrl) {
    if (cfg.provider) hc.invalidateHealthCache(cfg.provider);
    console.error('[CODERUN] Missing provider URL', safeProviderName(cfg.provider));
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
    wr.postWebviewMessage(webview, noUrlResult.webviewPayload, '[HEALTH]');
    return noUrlResult;
  }

  var needsKey = cf.needsApiKey(cfg.provider, cfg.apiType);
  if (needsKey && !cfg.apiKey) {
    hc.invalidateHealthCache(cfg.provider);
    console.error('[CODERUN] Missing provider key', safeProviderName(cfg.provider));
    var noKeyResult = {
      statusBar: {
        text: '$(warning) CodeRun (No API Key)',
        tooltip: 'Please set API key in CodeRun settings'
      },
      webviewPayload: {
        type: 'healthStatus',
        online: false,
        provider: cfg.provider || 'none',
        error: cfg.provider === 'bedrock'
          ? 'Enter a Bedrock API key or select AWS credentials in settings and click Save.'
          : 'API key required. Please enter your API key in settings and click Save.',
        models: []
      }
    };
    applyStatusBar(statusBarItem, noKeyResult.statusBar);
    wr.postWebviewMessage(webview, noKeyResult.webviewPayload, '[HEALTH]');
    return noKeyResult;
  }

  var cacheKey = hc.buildHealthCacheKey(cfg);
  if (!forceRefresh) {
    var cached = hc.getCachedHealth(cacheKey);
    if (cached && (!cached.webviewPayload.availabilityExpires || cached.webviewPayload.availabilityExpires > Date.now())) {
      applyStatusBar(statusBarItem, cached.statusBar);
      wr.postWebviewMessage(webview, cached.webviewPayload, '[HEALTH]');
      return cached;
    }
    var pending = hc.getInFlightHealth(cacheKey);
    if (pending) {
      var coalesced = await pending;
      if (!coalesced || (options?.isCurrent && !options.isCurrent())) return null;
      applyStatusBar(statusBarItem, coalesced.statusBar);
      wr.postWebviewMessage(webview, coalesced.webviewPayload, '[HEALTH]');
      return coalesced;
    }
  }

  // Only the latest request for this provider owns the cache and UI.
  if (!forceRefresh) hc.invalidateHealthCache(cfg.provider);
  async function publishCurrentCheck() {
    var checked = await executeHealthCheck(cfg, forceRefresh);
    if (hc.getInFlightHealth(cacheKey) !== pendingCheck) return null;
    hc.clearInFlightHealth(cacheKey);
    if (options?.isCurrent && !options.isCurrent()) return null;
    if (checked.webviewPayload.online) hc.setCachedHealth(cacheKey, checked);
    return checked;
  }
  var pendingCheck = publishCurrentCheck();
  hc.setInFlightHealth(cacheKey, pendingCheck);
  var result = await pendingCheck;
  if (!result) return null;
  applyStatusBar(statusBarItem, result.statusBar);
  wr.postWebviewMessage(webview, result.webviewPayload, '[HEALTH]');
  return result;
}
