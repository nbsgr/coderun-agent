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

var activeBatch;

async function checkOneSavedProvider(webview, provName, extensionContext, statusBarItem, options) {
  try {
    if (!options.isCurrent()) return null;
    return await hs.checkProviderHealth(webview, null, extensionContext, statusBarItem, { ...options, provider: provName });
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

var MAX_CONCURRENT_HEALTH_CHECKS = 4;

async function runWithConcurrencyLimit(taskFns, concurrencyLimit) {
  var results = new Array(taskFns.length);
  var nextIndex = 0;

  async function workerLoop() {
    while (nextIndex < taskFns.length) {
      var currentIdx = nextIndex;
      nextIndex++;
      try {
        results[currentIdx] = await taskFns[currentIdx]();
      } catch (taskErr) {
        console.debug('[REFRESH] Concurrent provider check skipped:', taskErr ? taskErr.message : taskErr);
        results[currentIdx] = null;
      }
    }
  }

  var workerCount = Math.min(concurrencyLimit, taskFns.length);
  var workers = [];
  for (var w = 0; w < workerCount; w++) {
    workers.push(workerLoop());
  }
  await Promise.all(workers);
  return results;
}

async function executeRefreshAllProviderModels(webview, extensionContext, statusBarItem, forceRefresh) {
  // Superseded workers must not launch new requests or dismiss a newer spinner.
  var batch = {};
  activeBatch = batch;
  function isCurrent() {
    return activeBatch === batch;
  }
  var checkOptions = { force: forceRefresh, isCurrent };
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

    // Prioritize activeProvider first so the status bar and active model resolve immediately
    var orderedKeys = [];
    if (activeProvider && providerKeys.indexOf(activeProvider) !== -1) {
      orderedKeys.push(activeProvider);
    }
    for (var okIdx = 0; okIdx < providerKeys.length; okIdx++) {
      if (providerKeys[okIdx] !== activeProvider) {
        orderedKeys.push(providerKeys[okIdx]);
      }
    }

    var taskFns = [];
    function createCheckTask(provName, targetBar) {
      return function runOneProviderCheck() {
        return checkOneSavedProvider(webview, provName, extensionContext, targetBar, checkOptions);
      };
    }
    for (var i = 0; i < orderedKeys.length; i++) {
      var targetStatusBar = orderedKeys[i] === activeProvider ? statusBarItem : null;
      taskFns.push(createCheckTask(orderedKeys[i], targetStatusBar));
    }
    if (activeProvider && orderedKeys.indexOf(activeProvider) === -1) {
      taskFns.unshift(function runActiveFallbackCheck() {
        return hs.checkProviderHealth(webview, null, extensionContext, statusBarItem, checkOptions);
      });
    }

    var settled = await runWithConcurrencyLimit(taskFns, MAX_CONCURRENT_HEALTH_CHECKS);
    for (var j = 0; j < settled.length; j++) {
      if (settled[j]) {
        collectedPayloads.push(settled[j]);
      }
    }
    return isCurrent() ? collectedPayloads : [];
  } finally {
    if (isCurrent()) wr.postWebviewMessage(webview, { type: 'modelsRefreshComplete' }, '[REFRESH]');
  }
}

export async function refreshAllProviderModels(webview, extensionContext, statusBarItem, options) {
  var forceRefresh = Boolean(options && options.force);
  var existingRun = hc.getActiveRefreshPromise();
  if (!forceRefresh && existingRun) {
    var sharedPayloads = await existingRun;
    if (hc.getActiveRefreshPromise() && hc.getActiveRefreshPromise() !== existingRun) {
      return await refreshAllProviderModels(webview, extensionContext, statusBarItem, options);
    }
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
