// providerRefreshService.js
// Refreshes available models across all configured AI providers in parallel with coalescing.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as hc from './healthCache.js';
import * as hs from './healthService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// MULTI-PROVIDER MODEL REFRESH
// ==========================================

function resolveActiveProviderName(extensionContext) {
  var selected = sm.getSelectedProvider(extensionContext);
  if (selected === 'qwen') {
    return 'ollama';
  }
  if (selected) {
    return selected;
  }
  var baseCfg = cf.getConfig();
  return (baseCfg && baseCfg.provider) ? baseCfg.provider : 'ollama';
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

async function checkOneSavedProvider(webview, provName, extensionContext, statusBarItem, options) {
  try {
    var provCfg = await cf.getProviderConfigByName(extensionContext, provName);
    return await hs.checkProviderHealth(webview, provCfg, extensionContext, statusBarItem, options);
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
      wr.postWebviewMessage(webview, payloads[i].webviewPayload, '[REFRESH]');
    }
  }
  wr.postWebviewMessage(webview, { type: 'modelsRefreshComplete' }, '[REFRESH]');
}

async function executeRefreshAllProviderModels(webview, extensionContext, statusBarItem, forceRefresh) {
  var checkOptions = forceRefresh ? { force: true } : undefined;
  var collectedPayloads = [];
  try {
    var allConfigs = cf.getAllProviderConfigs(extensionContext);
    var providerKeys = resolveRefreshTargetProviders(allConfigs);
    var activeProvider = resolveActiveProviderName(extensionContext);

    if (!providerKeys.length) {
      var singleRes = await hs.checkProviderHealth(webview, null, extensionContext, statusBarItem, checkOptions);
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
    if (activeProvider && providerKeys.indexOf(activeProvider) === -1) {
      promises.push(hs.checkProviderHealth(webview, null, extensionContext, statusBarItem, checkOptions));
    }
    var settled = await Promise.allSettled(promises);
    for (var j = 0; j < settled.length; j++) {
      if (settled[j].status === 'fulfilled' && settled[j].value) {
        collectedPayloads.push(settled[j].value);
      }
    }
    return collectedPayloads;
  } finally {
    wr.postWebviewMessage(webview, { type: 'modelsRefreshComplete' }, '[REFRESH]');
  }
}

export async function refreshAllProviderModels(webview, extensionContext, statusBarItem, options) {
  var forceRefresh = Boolean(options && options.force);
  var existingRun = hc.getActiveRefreshPromise();
  if (!forceRefresh && existingRun) {
    var sharedPayloads = await existingRun;
    replayRefreshPayloads(webview, sharedPayloads);
    return sharedPayloads;
  }
  var runPromise = executeRefreshAllProviderModels(webview, extensionContext, statusBarItem, forceRefresh);
  hc.setActiveRefreshPromise(runPromise);
  try {
    return await runPromise;
  } finally {
    if (hc.getActiveRefreshPromise() === runPromise) {
      hc.setActiveRefreshPromise(null);
    }
  }
}
