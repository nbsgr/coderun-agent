// healthService.js
// Executes provider health checks and status bar / webview status updates.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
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

async function executeHealthCheck(cfg, cacheKey) {
  console.log('[CODERUN] Checking health for provider:', cfg.provider, 'at', cfg.baseUrl, 'model:', cfg.model);
  try {
    var provider = pm.createProvider(cfg);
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
    hc.setCachedHealth(cacheKey, onlineResult);
    return onlineResult;
  } catch (err) {
    var errMsg = err && err.message ? err.message : String(err || 'Connection failed');
    console.error('[CODERUN] Health check failed for provider ' + cfg.provider + ' at ' + cfg.baseUrl + ':', errMsg);
    hc.deleteCachedHealth(cacheKey);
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
  } finally {
    hc.clearInFlightHealth(cacheKey);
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
    wr.postWebviewMessage(webview, noUrlResult.webviewPayload, '[HEALTH]');
    return noUrlResult;
  }

  if (cf.needsApiKey(cfg.provider) && !cfg.apiKey) {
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
    wr.postWebviewMessage(webview, noKeyResult.webviewPayload, '[HEALTH]');
    return noKeyResult;
  }

  var cacheKey = hc.buildHealthCacheKey(cfg);
  if (!forceRefresh) {
    var cached = hc.getCachedHealth(cacheKey);
    if (cached) {
      applyStatusBar(statusBarItem, cached.statusBar);
      wr.postWebviewMessage(webview, cached.webviewPayload, '[HEALTH]');
      return cached;
    }
    var pending = hc.getInFlightHealth(cacheKey);
    if (pending) {
      var coalesced = await pending;
      applyStatusBar(statusBarItem, coalesced.statusBar);
      wr.postWebviewMessage(webview, coalesced.webviewPayload, '[HEALTH]');
      return coalesced;
    }
  }

  var pendingCheck = executeHealthCheck(cfg, cacheKey);
  hc.setInFlightHealth(cacheKey, pendingCheck);
  var result = await pendingCheck;
  applyStatusBar(statusBarItem, result.statusBar);
  wr.postWebviewMessage(webview, result.webviewPayload, '[HEALTH]');
  return result;
}
