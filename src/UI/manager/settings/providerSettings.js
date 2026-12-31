// providerSettings.js
// Applies VS Code settings, switches providers, saves profiles, and manages saved provider cards.
// Pure functions, traditional function declarations only.

import * as bedrockRegions from './bedrockRegions.js';
import * as aws from '../models/bedrockEndpoint.js';
import * as cs from '../dashboard/conversationStore.js';
import * as ds from '../dashboard/dashboardState.js';
import * as ms from '../models/modelSelector.js';
import * as sa from '../subagents/subagentSettingsView.js';

// ==========================================
// PROVIDER CONFIGURATION & SAVED PROFILES MANAGER
// ==========================================

export function setDashboardWorkspace(folderPath) {
  ds.state.workspaceFolder = folderPath || "";
  var display = document.getElementById("cfgWorkspaceDisplay");
  if (display) display.textContent = ds.state.workspaceFolder || "(not detected)";
  cs.saveStateToVscode();
}

export function applyVscodeSettings(vscodeSettings) {
  if (!vscodeSettings) return;
  ds.state.settingsLoadedFromVscode = true;

  if (vscodeSettings.provider !== undefined) {
    ds.state.provider = vscodeSettings.provider;
    ds.state.settings.provider = vscodeSettings.provider;
  }
  if (vscodeSettings.baseUrl !== undefined) {
    ds.state.baseUrl = vscodeSettings.baseUrl;
    ds.state.settings.baseUrl = vscodeSettings.baseUrl;
  }
  if (vscodeSettings.model !== undefined) {
    ds.state.settings.model = vscodeSettings.model;
    if (!ds.state.modelSelectionDirty && (!ds.state.selectedModel || (vscodeSettings.provider && ds.state.selectedProvider !== vscodeSettings.provider))) {
      ds.state.selectedModel = vscodeSettings.model;
    }
  }
  if (vscodeSettings.maxIterations !== undefined) ds.state.settings.maxIterations = vscodeSettings.maxIterations;
  if (vscodeSettings.streaming !== undefined) ds.state.settings.streaming = vscodeSettings.streaming;
  if (vscodeSettings.showThinking !== undefined) ds.state.settings.showThinking = vscodeSettings.showThinking;
  if (vscodeSettings.confirmDangerous !== undefined) ds.state.settings.confirmDangerous = vscodeSettings.confirmDangerous;
  if (vscodeSettings.enableTools !== undefined) ds.state.settings.enableTools = vscodeSettings.enableTools;
  if (vscodeSettings.dictationEngine) ds.state.settings.dictationEngine = vscodeSettings.dictationEngine;
  if (vscodeSettings.enableStt !== undefined) {
    ds.state.settings.enableStt = vscodeSettings.enableStt === true;
    if (typeof window.setDictationEnabled === "function") {
      window.setDictationEnabled(ds.state.settings.enableStt, ds.state.settings.dictationEngine);
    }
  }
  if (vscodeSettings.preloadDictationModel !== undefined) ds.state.settings.preloadDictationModel = vscodeSettings.preloadDictationModel === true;
  if (vscodeSettings.dictationModelPath !== undefined) ds.state.settings.dictationModelPath = vscodeSettings.dictationModelPath || "";
  if (vscodeSettings.enableTts !== undefined) ds.state.settings.enableTts = vscodeSettings.enableTts;
  if (vscodeSettings.ttsRate !== undefined) ds.state.settings.ttsRate = vscodeSettings.ttsRate;
  if (vscodeSettings.ttsVoice !== undefined) ds.state.settings.ttsVoice = vscodeSettings.ttsVoice;
  if (vscodeSettings.hasApiKey !== undefined) ds.state.hasApiKey = vscodeSettings.hasApiKey;

  // Subagent settings
  if (vscodeSettings.subagentProvider !== undefined) ds.state.settings.subagentProvider = vscodeSettings.subagentProvider;
  if (vscodeSettings.subagentModel !== undefined) ds.state.settings.subagentModel = vscodeSettings.subagentModel;
  if (vscodeSettings.subagentMaxConcurrent !== undefined) ds.state.settings.subagentMaxConcurrent = vscodeSettings.subagentMaxConcurrent;
  if (vscodeSettings.subagentMaxIterations !== undefined) ds.state.settings.subagentMaxIterations = vscodeSettings.subagentMaxIterations;
  if (vscodeSettings.subagentMaxDepth !== undefined) ds.state.settings.subagentMaxDepth = vscodeSettings.subagentMaxDepth;
  if (vscodeSettings.apiType !== undefined) ds.state.settings.apiType = vscodeSettings.apiType;
  if (vscodeSettings.reasoningEffort !== undefined) ds.state.settings.reasoningEffort = vscodeSettings.reasoningEffort || '';

  updateSettingsUI();
  ms.updateModelStatus();
  ms.updateModelSelectValue();
  sa.renderSubagentSettings();
}

export function updateSettingsUI() {
  var providerEl = document.getElementById("cfgProvider");
  var baseUrlEl = document.getElementById("cfgBaseUrl");
  var apiKeyEl = document.getElementById("cfgApiKey");
  var modelEl = document.getElementById("cfgModel");
  var maxIterEl = document.getElementById("cfgMaxIterations");
  var streamingEl = document.getElementById("cfgStreaming");
  var showThinkingEl = document.getElementById("cfgShowThinking");
  var compNameGroup = document.getElementById("cfgCompatibleNameGroup");
  var compNameEl = document.getElementById("cfgCompatibleName");
  var compApiTypeGroup = document.getElementById("cfgCompatibleApiTypeGroup");
  var compApiTypeEl = document.getElementById("cfgCompatibleApiType");

  var currentProvider = ds.state.settings.provider || 'ollama';
  var isCompatible = currentProvider === 'compatible' || currentProvider.startsWith('compatible:');

  if (providerEl) {
    // Re-populate dropdown dynamically
    var configs = ds.state.savedProviderConfigs || {};
    var keys = Object.keys(configs);
    
    var html = 
      '<option value="ollama">Ollama</option>' +
      '<option value="openai">OpenAI</option>' +
      '<option value="anthropic">Anthropic</option>' +
      '<option value="gemini">Google Gemini</option>' +
      '<option value="openrouter">OpenRouter</option>' +
      '<option value="bedrock">AWS Bedrock</option><option value="xai">xAI (Grok)</option>' +
      '<option value="groq">Groq</option>';

    // Add custom compatible options
    var hasCurrentAsCustom = false;
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key.startsWith('compatible:')) {
        var cfg = configs[key] || {};
        html += '<option value="' + ds.esc(key) + '">' + ds.esc(ds.formatProviderDisplayLabel(key, cfg)) + '</option>';
        if (key === currentProvider) {
          hasCurrentAsCustom = true;
        }
      }
    }

    // If the current provider is compatible:XYZ but not saved yet
    if (currentProvider && currentProvider.startsWith('compatible:') && !hasCurrentAsCustom) {
      html += '<option value="' + ds.esc(currentProvider) + '">' + ds.esc(ds.formatProviderDisplayLabel(currentProvider, ds.state.settings)) + '</option>';
    }

    html += '<option value="compatible">OpenAI/Anthropic/Gemini Compatible (New...)</option>';
    providerEl.innerHTML = html;
    providerEl.value = currentProvider;
  }

  var showApiTypeSelector = isCompatible || currentProvider === 'openai' || currentProvider === 'gemini';
  if (compNameGroup && compNameEl && compApiTypeGroup && compApiTypeEl) {
    for (var option of compApiTypeEl.options || []) {
      option.hidden = !isCompatible && (currentProvider === 'gemini'
        ? !['gemini', 'gemini-chat'].includes(option.value)
        : !['openai', 'openai-responses'].includes(option.value));
    }
    if (isCompatible) {
      compNameGroup.style.display = 'flex';
      compApiTypeGroup.style.display = 'flex';
      if (currentProvider.startsWith('compatible:')) {
        compNameEl.value = currentProvider.substring(11);
        var saved = (ds.state.savedProviderConfigs || {})[currentProvider] || {};
        compApiTypeEl.value = ds.state.settings.apiType || saved.apiType || 'openai';
      } else {
        compNameEl.value = '';
        compApiTypeEl.value = ds.state.settings.apiType || 'openai';
      }
    } else if (showApiTypeSelector) {
      compNameGroup.style.display = 'none';
      compApiTypeGroup.style.display = 'flex';
      compNameEl.value = '';
      var openAiApiType = ds.state.settings.apiType === 'openai-responses' ? 'openai-responses' : 'openai';
      compApiTypeEl.value = currentProvider === 'gemini'
        ? (ds.state.settings.apiType === 'gemini-chat' ? 'gemini-chat' : 'gemini') : openAiApiType;
    } else {
      compNameGroup.style.display = 'none';
      compApiTypeGroup.style.display = 'none';
      compNameEl.value = '';
      compApiTypeEl.value = 'openai';
    }
  }

  var defaultUrl = ds.PROVIDER_DEFAULT_URLS[currentProvider] !== undefined ? ds.PROVIDER_DEFAULT_URLS[currentProvider] : '';
  if (baseUrlEl) {
    baseUrlEl.value = (ds.state.settings.baseUrl !== undefined && ds.state.settings.baseUrl !== null && ds.state.settings.baseUrl !== '') ? ds.state.settings.baseUrl : defaultUrl;
  }

  // Check if the current selected provider has a saved key, otherwise show empty
  var configs = ds.state.savedProviderConfigs || {};
  var keyMap = ds.state.providerHasKeyMap || {};
  var hasApiKeyForCurrent = false;
  if (configs[currentProvider] && configs[currentProvider].apiKey) {
    hasApiKeyForCurrent = true;
  } else if (keyMap[currentProvider]) {
    hasApiKeyForCurrent = true;
  } else if (currentProvider === ds.state.settings.provider && ds.state.hasApiKey) {
    hasApiKeyForCurrent = true;
  }
  if (apiKeyEl) apiKeyEl.value = hasApiKeyForCurrent ? "••••••••" : "";

  var apiKeyGroup = apiKeyEl ? apiKeyEl.closest('.cr-input-group') : null;
  var baseUrlGroup = baseUrlEl ? baseUrlEl.closest('.cr-input-group') : null;
  if (apiKeyGroup) apiKeyGroup.style.display = 'flex';
  var bedrock = currentProvider === 'bedrock';
  var awsGroup = document.getElementById('cfgBedrockGroup');
  var awsAuth = document.getElementById('cfgBedrockAuth');
  if (awsGroup) awsGroup.style.display = bedrock ? 'flex' : 'none';
  if (baseUrlGroup) baseUrlGroup.style.display = bedrock ? 'none' : 'flex';
  if (bedrock && awsAuth) {
    var selectedEndpoint = aws.parseEndpoint(baseUrlEl.value);
    bedrockRegions.setRegion(document.getElementById('cfgBedrockRegion'), document.getElementById('cfgBedrockCustom'), selectedEndpoint);
    awsAuth.value = ds.state.settings.apiType === 'aws-iam' ? 'aws-iam' : 'openai';
    function updateBedrockAuth() {
      if (apiKeyGroup) apiKeyGroup.style.display = awsAuth.value === 'aws-iam' ? 'none' : 'flex';
    }
    awsAuth.onchange = updateBedrockAuth;
    updateBedrockAuth();
  }

  var modelVal = ds.state.settings.model || '';
  if (!modelVal && configs[currentProvider] && configs[currentProvider].model) {
    modelVal = configs[currentProvider].model;
  } else if (!modelVal && ds.state.selectedProvider === currentProvider && ds.state.selectedModel) {
    modelVal = ds.state.selectedModel;
  }
  if (modelEl) modelEl.value = modelVal;
  var reasoningEffortEl = document.getElementById("cfgReasoningEffort");
  if (reasoningEffortEl) reasoningEffortEl.value = ds.state.settings.reasoningEffort || '';
  if (maxIterEl) maxIterEl.value = ds.state.settings.maxIterations || 20;
  if (streamingEl) streamingEl.checked = ds.state.settings.streaming !== false;
  if (showThinkingEl) showThinkingEl.checked = ds.state.settings.showThinking !== false;
  var enableTtsEl = document.getElementById("cfgEnableTts");
  var ttsRateEl = document.getElementById("cfgTtsRate");
  var ttsVoiceEl = document.getElementById("cfgTtsVoice");
  if (enableTtsEl) enableTtsEl.checked = ds.state.settings.enableTts !== false;
  if (ttsRateEl) ttsRateEl.value = ds.state.settings.ttsRate || 1.0;
  if (ttsVoiceEl) ttsVoiceEl.value = ds.state.settings.ttsVoice || '';
  var engineEl = document.getElementById("cfgDictationEngine");
  if (engineEl) engineEl.value = ds.state.settings.dictationEngine || "tinyasr";
  var enableSttEl = document.getElementById("cfgEnableStt");
  var preloadSttEl = document.getElementById("cfgPreloadStt");
  var sttEnabledFlag = ds.state.settings.enableStt === true;
  if (enableSttEl) enableSttEl.checked = sttEnabledFlag;
  if (preloadSttEl) preloadSttEl.checked = ds.state.settings.preloadDictationModel === true;
  updateSttDetailsDisplay(sttEnabledFlag);
  var globalToolsToggle = document.getElementById("mcpGlobalToolsToggle");
  if (globalToolsToggle) globalToolsToggle.checked = ds.state.settings.enableTools !== false;
}

function handleLoadProviderBtnClick(e) {
  e.stopPropagation();
  var btn = e.currentTarget;
  var item = btn.closest('.cr-saved-provider-item');
  var prov = item ? item.dataset.provider : '';
  var configs = ds.state.savedProviderConfigs || {};
  if (prov && configs[prov]) {
    loadProviderToForm(prov, configs[prov]);
  }
}

function handleRemoveProviderBtnClick(e) {
  e.stopPropagation();
  var btn = e.currentTarget;
  var item = btn.closest('.cr-saved-provider-item');
  var prov = item ? item.dataset.provider : '';
  var configs = ds.state.savedProviderConfigs || {};
  if (prov) {
    delete configs[prov];
    ds.state.savedProviderConfigs = configs;
    renderSavedProviders();
    if (ds.state.isVsCode && window.VSCODE_API) {
      window.VSCODE_API.postMessage({ type: 'removeProviderConfig', provider: prov });
    }
  }
}

export function renderSavedProviders() {
  var section = document.getElementById("savedProvidersSection");
  if (!section) return;
  var configs = ds.state.savedProviderConfigs || {};
  var keys = Object.keys(configs);
  if (!keys.length) {
    section.innerHTML = '';
    return;
  }
  var html = '<div class="cr-saved-providers-heading">Saved Providers</div>';
  for (var i = 0; i < keys.length; i++) {
    var prov = keys[i];
    var cfg = configs[prov] || {};
    var label = ds.formatProviderDisplayLabel(prov, cfg);
    var keyMap = ds.state.providerHasKeyMap || {};
    var hasKey = keyMap[prov] ? '🔑' : '○';
    var defaultUrl = ds.PROVIDER_DEFAULT_URLS[prov] || '';
    var rawUrl = cfg.baseUrl || defaultUrl;
    var url = rawUrl ? rawUrl.replace(/^https?:\/\//, '').substring(0, 30) : '(no URL)';
    var provErr = (ds.state.providerErrors && ds.state.providerErrors[prov]) || '';
    var errBadge = provErr ? ' <span class="cr-saved-provider-error" title="' + ds.esc(provErr) + '">⚠️</span>' : '';
    var itemTitle = label + (provErr ? ' — Error: ' + provErr : '');
    html += '<div class="cr-saved-provider-item" data-provider="' + ds.esc(prov) + '">' +
      '<span class="cr-saved-provider-name" title="' + ds.esc(itemTitle) + '">' + hasKey + ' ' + ds.esc(label) + errBadge + '</span>' +
      '<span class="cr-saved-provider-url" title="' + ds.esc(rawUrl || '') + '">' + ds.esc(url) + '</span>' +
      '<button class="cr-saved-provider-load" title="Load this provider\'s settings">Load</button>' +
      '<button class="cr-saved-provider-remove" title="Remove this provider config">✕</button>' +
      '</div>';
  }
  section.innerHTML = html;

  var loadBtns = section.querySelectorAll('.cr-saved-provider-load');
  for (var li = 0; li < loadBtns.length; li++) {
    loadBtns[li].onclick = handleLoadProviderBtnClick;
  }

  var removeBtns = section.querySelectorAll('.cr-saved-provider-remove');
  for (var ri = 0; ri < removeBtns.length; ri++) {
    removeBtns[ri].onclick = handleRemoveProviderBtnClick;
  }

  sa.renderSubagentSettings();
}

function loadProviderToForm(provider, cfg) {
  if (!cfg) cfg = {};
  var defaultUrl = ds.PROVIDER_DEFAULT_URLS[provider] !== undefined ? ds.PROVIDER_DEFAULT_URLS[provider] : '';
  ds.state.provider = provider;
  ds.state.settings.provider = provider;
  ds.state.settings.baseUrl = cfg.baseUrl || defaultUrl;
  ds.state.settings.apiKey = '';
  var keyMap = ds.state.providerHasKeyMap || {};
  ds.state.hasApiKey = !!keyMap[provider];
  ds.state.settings.model = cfg.model || '';
  ds.state.settings.apiType = cfg.apiType || 'openai';
  ds.state.settings.reasoningEffort = cfg.reasoningEffort || '';

  if (cfg.model) {
    ds.state.selectedModel = cfg.model;
    ds.state.selectedProvider = provider;
    ms.updateModelStatus();
    ms.updateModelSelectValue();
  }

  updateSettingsUI();
}

export function removeRetiredQwenCookie() {
  ds.state.qwenCookie = '';
  if (ds.state.providerHasKeyMap) ds.state.providerHasKeyMap.qwen = false;
  if (typeof window !== 'undefined') window.activeQwenCookie = '';
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem('coderun_qwen_cookie');
  } catch (err) {
    console.warn('[SETTINGS] Could not remove retired provider cookie from webview storage:', err.message);
  }
}

export function loadStandaloneSettings() {
  // Standalone fallback: read from localStorage or window.CODERUN_CONFIG
  try {
    var saved = JSON.parse(localStorage.getItem(ds.SETTINGS_KEY) || "{}");
    if (saved.provider) ds.state.provider = ds.state.settings.provider = saved.provider;
    if (saved.baseUrl) ds.state.baseUrl = ds.state.settings.baseUrl = saved.baseUrl;
    if (saved.apiKey) ds.state.apiKey = ds.state.settings.apiKey = saved.apiKey;
    if (saved.model) {
      ds.state.settings.model = saved.model;
      ds.state.selectedModel = saved.model;
    } else {
      var storedModel = localStorage.getItem(ds.MODEL_KEY);
      if (storedModel && !ds.state.selectedModel) {
        ds.state.selectedModel = storedModel;
      }
    }
  } catch (_) {
    // Intentionally ignore storage read/parse error to fall back to default settings
  }

  // Override with window.CODERUN_CONFIG if present
  if (window.CODERUN_CONFIG) {
    if (window.CODERUN_CONFIG.provider) ds.state.provider = ds.state.settings.provider = window.CODERUN_CONFIG.provider;
    if (window.CODERUN_CONFIG.baseUrl) ds.state.baseUrl = ds.state.settings.baseUrl = window.CODERUN_CONFIG.baseUrl;
    if (window.CODERUN_CONFIG.model) {
      ds.state.settings.model = window.CODERUN_CONFIG.model;
      if (!ds.state.selectedModel) ds.state.selectedModel = window.CODERUN_CONFIG.model;
    }
  }

  updateSettingsUI();
}

export function handleCfgProviderFocus() {
  updateSettingsUI();
}

export function handleCfgProviderChange() {
  var providerEl = document.getElementById("cfgProvider");
  var provider = providerEl ? providerEl.value : '';
  var configs = ds.state.savedProviderConfigs || {};
  var saved = configs[provider] || null;
  var defaultUrl = ds.PROVIDER_DEFAULT_URLS[provider] !== undefined ? ds.PROVIDER_DEFAULT_URLS[provider] : '';

  ds.state.settings.provider = provider;
  ds.state.provider = provider;

  if (saved) {
    ds.state.settings.baseUrl = saved.baseUrl || defaultUrl;
    ds.state.settings.apiKey = '';
    ds.state.settings.model = saved.model || '';
    ds.state.settings.apiType = saved.apiType || 'openai';
    ds.state.settings.reasoningEffort = saved.reasoningEffort || '';
    var keyMap = ds.state.providerHasKeyMap || {};
    ds.state.hasApiKey = !!keyMap[provider];
  } else {
    ds.state.settings.baseUrl = defaultUrl;
    ds.state.settings.apiKey = '';
    ds.state.settings.model = '';
    ds.state.settings.apiType = 'openai';
    ds.state.settings.reasoningEffort = '';
    ds.state.hasApiKey = false;
  }

  updateSettingsUI();
}

export function handleCompApiTypeChange() {
  var compApiTypeEl = document.getElementById("cfgCompatibleApiType");
  if (!compApiTypeEl) return;
  var newApiType = compApiTypeEl.value || 'openai';
  ds.state.settings.apiType = newApiType;
  var baseUrlEl = document.getElementById("cfgBaseUrl");
  if (baseUrlEl) {
    if (newApiType === 'anthropic') {
      baseUrlEl.placeholder = 'https://api.anthropic.com/v1';
    } else if (newApiType === 'gemini-chat') {
      baseUrlEl.placeholder = 'https://generativelanguage.googleapis.com/v1beta/openai';
    } else if (newApiType === 'gemini') {
      baseUrlEl.placeholder = 'https://generativelanguage.googleapis.com/v1beta';
    } else {
      baseUrlEl.placeholder = 'https://api.openai.com/v1';
    }
  }
}

function deriveCompatibleNameFromUrl(baseUrl) {
  if (!baseUrl) return '';
  try {
    var normalized = /^https?:\/\//i.test(baseUrl) ? baseUrl : ('https://' + baseUrl);
    var parsedUrl = new URL(normalized);
    var host = String(parsedUrl.hostname || '').replace(/^www\./i, '');
    return host || '';
  } catch (_) {
    return '';
  }
}

export function handleSaveSettingsClick() {
  var newProvider = document.getElementById("cfgProvider").value;
  var compNameEl = document.getElementById("cfgCompatibleName");
  var compApiTypeEl = document.getElementById("cfgCompatibleApiType");
  var baseUrlInputEl = document.getElementById("cfgBaseUrl");
  var typedBaseUrl = baseUrlInputEl ? baseUrlInputEl.value.trim() : '';
  var customApiType = 'openai';
  if (newProvider === 'compatible' || newProvider.startsWith('compatible:')) {
    var customName = compNameEl ? compNameEl.value.trim() : '';
    customApiType = compApiTypeEl ? compApiTypeEl.value : 'openai';
    if (!customName && typedBaseUrl) {
      customName = deriveCompatibleNameFromUrl(typedBaseUrl);
      if (compNameEl && customName) {
        compNameEl.value = customName;
      }
    }
    if (customName) {
      newProvider = 'compatible:' + customName;
    } else {
      newProvider = 'compatible';
    }
  } else if (newProvider === 'gemini') {
    customApiType = compApiTypeEl?.value === 'gemini-chat' ? 'gemini-chat' : 'gemini';
  } else if (newProvider === 'openai' && compApiTypeEl && compApiTypeEl.value === 'openai-responses') {
    customApiType = 'openai-responses';
  }

  var defaultUrl = ds.PROVIDER_DEFAULT_URLS[newProvider] !== undefined
    ? ds.PROVIDER_DEFAULT_URLS[newProvider]
    : (newProvider.indexOf('compatible:') === 0 ? '' : ds.DEFAULT_BASE_URL);
  var newBaseUrl = document.getElementById("cfgBaseUrl").value.trim();
  if (newProvider === 'bedrock') {
    var endpoint = aws.parseEndpoint(bedrockRegions.selectedRegion(
      document.getElementById('cfgBedrockRegion'), document.getElementById('cfgBedrockCustom')
    ));
    if (!endpoint) {
      window.webviewAlert('Enter an AWS Region or a Bedrock Runtime or Mantle URL.');
      return;
    }
    newBaseUrl = endpoint.baseUrl;
    customApiType = document.getElementById('cfgBedrockAuth').value;
  }
  var newApiKey = document.getElementById("cfgApiKey").value.trim();
  var newModel = document.getElementById("cfgModel").value.trim();
  var reasoningEffortEl = document.getElementById("cfgReasoningEffort");
  var newReasoningEffort = reasoningEffortEl ? String(reasoningEffortEl.value || '').trim() : '';
  var parsedMaxIter = parseInt(document.getElementById("cfgMaxIterations").value, 10);
  var newMaxIter = !isNaN(parsedMaxIter) ? parsedMaxIter : 20;
  if (newMaxIter < 1) newMaxIter = 1;
  if (newMaxIter > 100) newMaxIter = 100;
  var newStreaming = document.getElementById("cfgStreaming").checked;
  var newShowThinking = document.getElementById("cfgShowThinking").checked;
  var enableTtsInput = document.getElementById("cfgEnableTts");
  var ttsRateInput = document.getElementById("cfgTtsRate");
  var ttsVoiceInput = document.getElementById("cfgTtsVoice");
  var enableSttInput = document.getElementById("cfgEnableStt");
  var preloadSttInput = document.getElementById("cfgPreloadStt");
  var newEnableTts = enableTtsInput ? enableTtsInput.checked : true;
  var newEnableStt = enableSttInput ? Boolean(enableSttInput.checked) : false;
  var newPreloadStt = preloadSttInput ? Boolean(preloadSttInput.checked) : false;
  var parsedTtsRate = ttsRateInput ? parseFloat(ttsRateInput.value) : 1.0;
  var newTtsRate = (!isNaN(parsedTtsRate) && parsedTtsRate >= 0.5 && parsedTtsRate <= 2.0) ? parsedTtsRate : 1.0;
  var newTtsVoice = ttsVoiceInput ? ttsVoiceInput.value.trim() : "";

  ds.state.provider = newProvider;
  ds.state.baseUrl = newBaseUrl || defaultUrl;
  ds.state.settings.provider = newProvider;
  ds.state.settings.baseUrl = newBaseUrl || defaultUrl;
  ds.state.settings.model = newModel;
  ds.state.settings.maxIterations = newMaxIter;
  ds.state.settings.streaming = newStreaming;
  ds.state.settings.showThinking = newShowThinking;
  ds.state.settings.dictationEngine = selectedSpeechEngine();
  ds.state.settings.enableStt = newEnableStt;
  ds.state.settings.preloadDictationModel = newPreloadStt;
  ds.state.settings.enableTts = newEnableTts;
  ds.state.settings.ttsRate = newTtsRate;
  ds.state.settings.ttsVoice = newTtsVoice;
  ds.state.settings.apiType = customApiType;
  ds.state.settings.reasoningEffort = newReasoningEffort;
  if (typeof window.setDictationEnabled === "function") {
    window.setDictationEnabled(newEnableStt, ds.state.settings.dictationEngine);
  }
  updateSttDetailsDisplay(newEnableStt);

  ds.state.selectedProvider = newProvider;
  ds.state.modelSelectionDirty = false;
  ds.state.selectedModel = newModel;

  if (ds.state.isVsCode && window.VSCODE_API) {
    // A blank field after a failed secret lookup is not a request to erase the key.
    var knownKey = ds.state.providerHasKeyMap?.[newProvider];
    var apiKeyToSend = newApiKey || (knownKey ? '' : undefined);

    window.VSCODE_API.postMessage({
      type: "saveSettings",
      settings: {
        provider: newProvider,
        baseUrl: newBaseUrl || defaultUrl,
        model: newModel,
        maxIterations: newMaxIter,
        streaming: newStreaming,
        showThinking: newShowThinking,
        dictationEngine: ds.state.settings.dictationEngine,
        enableStt: newEnableStt,
        preloadDictationModel: newPreloadStt,
        enableTts: newEnableTts,
        ttsRate: newTtsRate,
        ttsVoice: newTtsVoice,
        apiType: customApiType,
        reasoningEffort: newReasoningEffort
      },
      apiKey: customApiType === 'aws-iam' ? undefined : apiKeyToSend
    });
  } else {
    try {
      localStorage.setItem(ds.SETTINGS_KEY, JSON.stringify({
        provider: newProvider,
        baseUrl: newBaseUrl || defaultUrl,
        apiKey: newProvider === 'bedrock' ? undefined : newApiKey,
        model: newModel
      }));
    } catch (_) {
      // Intentionally ignore localStorage quota/access restrictions when saving settings
    }
    ms.loadModels();
  }

  var button = document.getElementById("saveSettingsBtn");
  if (button) {
    button.textContent = "Saved";
    setTimeout(resetSaveSettingsButton, 1200);
  }
  ms.updateModelStatus();
  ms.updateModelSelectValue();
}

function resetSaveSettingsButton() {
  var button = document.getElementById("saveSettingsBtn");
  if (button) {
    button.textContent = "Save Settings";
  }
}

export function handleClearAllConvClick() {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "confirmClearAll" });
    return;
  }
  if (confirm("Delete all conversations?")) ds.hooks.performClearAll();
}

function selectedSpeechEngine() {
  var element = document.getElementById("cfgDictationEngine");
  return element && element.value === "nemotron" ? "nemotron" : "tinyasr";
}

function updateSttDetailsDisplay(isEnabled) {
  var engine = selectedSpeechEngine();
  var note = document.getElementById("cfgSpeechNote");
  if (note) note.textContent = engine === "nemotron"
    ? "Offline English dictation via Foundry Local (~600 MB). Download requires consent."
    : "Choose English (default), Telugu or Hindi beside the microphone. Offline with voice activity detection (~106 MiB). Download requires consent.";
  var sttState = ds.state.sttState || {};
  if (sttState.engine !== engine) sttState = {};
  var preloadEl = document.getElementById("cfgPreloadStt");
  var statusEl = document.getElementById("cfgSttStatusText");
  var prepBtn = document.getElementById("cfgPrepareSttBtn");
  if (preloadEl) {
    preloadEl.disabled = !isEnabled || engine === 'nemotron';
  }
  if (prepBtn) {
    prepBtn.disabled = !isEnabled;
    prepBtn.textContent = sttState.modelCached ? "Load Speech Model" : "Download Speech Model...";
  }
  if (statusEl) {
    if (!isEnabled) {
      statusEl.textContent = "Disabled (Not loaded in RAM)";
    } else if (sttState.modelLoaded) {
      statusEl.textContent = sttState.languages?.length === 3
        ? "TinyASR loaded in RAM · English, Hindi, Telugu"
        : "Loaded in RAM (Using on-device CPU/GPU)";
    } else if (sttState.modelCached) {
      statusEl.textContent = "Cached locally (Not in RAM until used)";
    } else {
      statusEl.textContent = "Not downloaded yet (Requires consent)";
    }
  }
}

export function handleCfgEnableSttChange() {
  var enableEl = document.getElementById("cfgEnableStt");
  var nextEnabled = Boolean(enableEl && enableEl.checked);
  updateSttDetailsDisplay(nextEnabled);
}

export function handlePrepareSttClick() {
  if (!ds.state.isVsCode || !window.VSCODE_API) return;
  var enableEl = document.getElementById("cfgEnableStt");
  if (enableEl && !enableEl.checked) {
    enableEl.checked = true;
  }
  ds.state.settings.enableStt = true;
  if (typeof window.setDictationEnabled === "function") {
    window.setDictationEnabled(true, selectedSpeechEngine());
  }
  updateSttDetailsDisplay(true);
  window.VSCODE_API.postMessage({ command: "prepareSttModel", engine: selectedSpeechEngine() });
}
