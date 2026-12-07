// readSettingsService.js
// Reads active provider settings, API key presence map, and broadcasts currentSettings.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
import { PROVIDER_DEFAULTS } from '../../agents/config/constants.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// SETTINGS SNAPSHOT ASSEMBLY
// ==========================================

export async function sendCurrentSettings(webview, extensionContext) {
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
      apiType: saved.apiType || baseCfg.apiType || 'openai',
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
      var key = await cf.getApiKey(extensionContext, activeProvider);
      var savedEntry = cf.getSavedProviderConfig(extensionContext, activeProvider);
      hasKey = (Boolean(key) && key.length > 0) || (Boolean(savedEntry) && Boolean(savedEntry.apiKey));
    } else {
      var defaultKey = await cf.getApiKey(extensionContext);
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
    function catchOneKey(err) {
      console.debug('[SETTINGS] Failed to check key for provider', pk, ':', err ? err.message : err);
      hasKeyMap[pk] = false;
    }
    return cf.getApiKey(extensionContext, pk)
      .then(resolveOneKey)
      .catch(catchOneKey);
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
      maxIterations: cfg.maxIterations,
      streaming: cfg.streaming,
      showThinking: cfg.showThinking,
      confirmDangerous: cfg.confirmDangerous,
      enableTools: cfg.enableTools !== false,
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
