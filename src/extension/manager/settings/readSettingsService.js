// readSettingsService.js
// Reads active provider settings, API key presence map, and broadcasts currentSettings.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
import { PROVIDER_DEFAULTS } from '../../agents/config/constants.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as pp from '../../repository/settings/providerProfileStore.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

var SECRET_READ_TIMEOUT_MS = 2500;

function readApiKeyWithTimeout(extensionContext, providerName) {
  var timerId = null;
  function timeoutRace(resolve) {
    timerId = setTimeout(function onSecretReadTimeout() {
      resolve('');
    }, SECRET_READ_TIMEOUT_MS);
  }
  return Promise.race([
    cf.getApiKey(extensionContext, providerName).catch(function onSecretErr(err) {
      console.debug('[SETTINGS] Error checking API key:', err ? err.message : err);
      return '';
    }),
    new Promise(timeoutRace)
  ]).finally(function clearSecretTimer() {
    if (timerId) {
      clearTimeout(timerId);
    }
  });
}

// ==========================================
// SETTINGS SNAPSHOT ASSEMBLY
// ==========================================

export async function sendCurrentSettings(webview, extensionContext) {
  await pp.migrateLegacyProviderApiKeys(extensionContext);
  var activeProvider = sm.getSelectedProvider(extensionContext);
  if (activeProvider === 'qwen') {
    activeProvider = 'ollama';
  }
  var cfg;
  if (activeProvider) {
    var saved = cf.getSavedProviderConfig(extensionContext, activeProvider) || {};
    var isCompatible = activeProvider.startsWith('compatible');
    var defaults = isCompatible ? PROVIDER_DEFAULTS.compatible : (PROVIDER_DEFAULTS[activeProvider] || PROVIDER_DEFAULTS.ollama);
    var currentSelectedModel = sm.getSelectedModel(extensionContext);
    var selectedProv = sm.getSelectedProvider(extensionContext);
    var modelToUse = saved.model || (selectedProv === activeProvider ? currentSelectedModel : '');
    var baseCfg = cf.getConfig();
    cfg = {
      provider: activeProvider,
      baseUrl: saved.baseUrl || defaults.baseUrl,
      model: modelToUse,
      apiType: saved.apiType || (baseCfg.provider === activeProvider && baseCfg.apiType) || (activeProvider === 'gemini' ? 'gemini' : 'openai'),
      reasoningEffort: (saved.reasoningEffort !== undefined ? saved.reasoningEffort : baseCfg.reasoningEffort) || '',
      maxIterations: baseCfg.maxIterations,
      streaming: baseCfg.streaming,
      showThinking: baseCfg.showThinking,
      confirmDangerous: baseCfg.confirmDangerous,
      enableTools: baseCfg.enableTools
    };
  } else {
    cfg = cf.getConfig();
  }

  var hasKey = false;
  try {
    if (activeProvider) {
      var key = await readApiKeyWithTimeout(extensionContext, activeProvider);
      var savedEntry = cf.getSavedProviderConfig(extensionContext, activeProvider);
      hasKey = (Boolean(key) && key.length > 0) || (Boolean(savedEntry) && Boolean(savedEntry.apiKey));
    } else {
      var defaultKey = await readApiKeyWithTimeout(extensionContext);
      hasKey = Boolean(defaultKey) && defaultKey.length > 0;
    }
  } catch (err) {
    console.debug('[SETTINGS] Error checking API key:', err ? err.message : err);
    hasKey = false;
  }

  var providerConfigs = cf.getAllProviderConfigs(extensionContext);
  var hasKeyMap = {};
  var providerKeys = Object.keys(providerConfigs);

  function checkOneKey(pk) {
    function resolveOneKey(pkKey) {
      hasKeyMap[pk] = Boolean(pkKey) && pkKey.length > 0;
    }
    return readApiKeyWithTimeout(extensionContext, pk).then(resolveOneKey);
  }

  var keyPromises = [];
  for (var pi = 0; pi < providerKeys.length; pi++) {
    keyPromises.push(checkOneKey(providerKeys[pi]));
  }
  await Promise.all(keyPromises);

  var globalCfg = cf.getConfig();
  wr.postWebviewMessage(webview, {
    type: 'currentSettings',
    settings: {
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      apiType: cfg.apiType || 'openai',
      reasoningEffort: cfg.reasoningEffort || '',
      inputCapabilities: globalCfg.inputCapabilities || {},
      maxIterations: cfg.maxIterations,
      streaming: cfg.streaming,
      showThinking: cfg.showThinking,
      confirmDangerous: cfg.confirmDangerous,
      enableTools: cfg.enableTools !== false,
      enableStt: globalCfg.enableStt === true,
      preloadDictationModel: globalCfg.preloadDictationModel === true,
      dictationModelPath: globalCfg.dictationModelPath || '',
      enableTts: globalCfg.enableTts !== false,
      ttsRate: globalCfg.ttsRate || 1.0,
      ttsVoice: globalCfg.ttsVoice || '',
      hasApiKey: hasKey,
      subagentProvider: globalCfg.subagentProvider || '',
      subagentModel: globalCfg.subagentModel || '',
      subagentMaxConcurrent: globalCfg.subagentMaxConcurrent || 10,
      subagentMaxIterations: globalCfg.subagentMaxIterations || 20,
      subagentMaxDepth: globalCfg.subagentMaxDepth !== undefined ? globalCfg.subagentMaxDepth : 1
    },
    providerConfigs: providerConfigs,
    providerHasKeyMap: hasKeyMap
  }, '[SETTINGS]');
}
