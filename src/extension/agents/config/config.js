import * as inputStore from '../../providers/inputCapabilityStore.js';

// config.js — Reads VS Code settings and merges with defaults
// All provider config (URL, model name) is read from VS Code settings and globalState.
// API keys are stored exclusively in VS Code encrypted secrets store.

import * as vscode from 'vscode';
import { PROVIDER_DEFAULTS, needsApiKey } from './constants.js';
import * as cs from '../../repository/settings/configStore.js';
import * as sk from '../../repository/settings/secretKeyStore.js';
import * as pp from '../../repository/settings/providerProfileStore.js';

var _cached = null;

export async function loadInputs(config, strict) {
  var key = config.provider + '/' + config.model;
  config.inputOverrides = cs.getCoderunWorkspaceConfig()?.get('inputCapabilities', {})?.[key];
  return inputStore.load(config, strict);
}

// Get the full configuration from VS Code settings.
export function getConfig() {
  if (_cached) return _cached;
  var cfg = cs.getCoderunWorkspaceConfig();
  if (!cfg) {
    return {
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      maxIterations: 20,
      streaming: true,
      showThinking: true,
      autoScroll: true,
      confirmDangerous: true,
      enableTools: true,
      requestTimeoutMs: 120000,
      dictationEngine: 'tinyasr',
      enableStt: false,
      preloadDictationModel: true,
      dictationModelPath: '',
      enableTts: true,
      ttsRate: 1.0,
      ttsVoice: '',
      apiType: 'openai',
      reasoningEffort: ''
    };
  }
  _cached = {
    provider: cfg.get('provider', 'ollama'),
    baseUrl: cfg.get('baseUrl', 'http://localhost:11434/v1'),
    model: cfg.get('model', ''),
    maxIterations: cfg.get('maxIterations', 20),
    requestBudget: cfg.get('requestBudget', 0),
    tokenBudget: cfg.get('tokenBudget', 0),
    providerConcurrency: cfg.get('providerConcurrency', 0),
    agentProfile: cfg.get('agentProfile', 'automatic'),
    autoResources: cfg.get('autoResources', true),
    resourcePreset: cfg.get('resourcePreset', 'performance'),
    taskTimeLimitSeconds: cfg.get('taskTimeLimitSeconds', 0),
    streaming: cfg.get('streaming', true),
    showThinking: cfg.get('showThinking', true),
    autoScroll: cfg.get('autoScroll', true),
    confirmDangerous: cfg.get('confirmDangerous', true),
    subagentProvider: cfg.get('subagentProvider', ''),
    subagentModel: cfg.get('subagentModel', ''),
    subagentMaxConcurrent: cfg.get('subagentMaxConcurrent', 10),
    subagentMaxDepth: cfg.get('subagentMaxDepth', 1),
    subagentMaxIterations: cfg.get('subagentMaxIterations', 20),
    subagentTimeoutMs: cfg.get('subagentTimeoutMs', 0),
    requestTimeoutMs: cfg.get('requestTimeoutMs', 120000),
    organization: cfg.get('organization', null),
    project: cfg.get('project', null),
    enableTools: cfg.get('enableTools', true),
    toolLoading: cfg.get('toolLoading', 'automatic'),
    workingCeiling: cfg.get('compaction.workingCeiling', 1000000),
    tokenSaver: cfg.get('compaction.tokenSaver', false),
    dictationEngine: cfg.get('dictationEngine', 'tinyasr'),
    enableStt: cfg.get('enableStt', false),
    preloadDictationModel: cfg.get('preloadDictationModel', true),
    dictationModelPath: cfg.get('dictationModelPath', ''),
    enableTts: cfg.get('enableTts', true),
    ttsRate: cfg.get('ttsRate', 1.0),
    ttsVoice: cfg.get('ttsVoice', ''),
    apiType: cfg.get('apiType', 'openai'),
    reasoningEffort: cfg.get('reasoningEffort', ''),
    browserBackend: cfg.get('browserBackend', 'vscodeLm'),
    browserHeadless: cfg.get('browserHeadless', true)
  };
  return _cached;
}

export function invalidateCache() {
  _cached = null;
}

// Build provider configuration object for API calls.
export function getProviderConfig() {
  var cfg = getConfig();
  var defaults = PROVIDER_DEFAULTS[cfg.provider] || PROVIDER_DEFAULTS.ollama;
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl || defaults.baseUrl,
    model: cfg.model,
    maxIterations: cfg.maxIterations,
    agentProfile: cfg.agentProfile,
    autoResources: cfg.autoResources,
    resourcePreset: cfg.resourcePreset,
    taskTimeLimitSeconds: cfg.taskTimeLimitSeconds,
    requestBudget: cfg.requestBudget,
    tokenBudget: cfg.tokenBudget,
    providerConcurrency: cfg.providerConcurrency,
    streaming: cfg.streaming !== false,
    needsKey: needsApiKey(cfg.provider, cfg.apiType),
    organization: cfg.organization,
    project: cfg.project,
    enableTools: cfg.enableTools !== false,
    dictationEngine: cfg.dictationEngine,
    enableStt: cfg.enableStt === true,
    preloadDictationModel: cfg.preloadDictationModel === true,
    dictationModelPath: cfg.dictationModelPath || '',
    enableTts: cfg.enableTts !== false,
    ttsRate: cfg.ttsRate || 1.0,
    ttsVoice: cfg.ttsVoice || '',
    apiType: cfg.apiType || 'openai',
    reasoningEffort: cfg.reasoningEffort || '',
    requestTimeoutMs: cfg.requestTimeoutMs || 120000
  };
}

// Get provider config with API key resolved from secrets.
export async function getProviderConfigWithKey(context) {
  var cfg = getProviderConfig();
  if (cfg.provider === 'bedrock') return getProviderConfigByName(context, cfg.provider);
  if (needsApiKey(cfg.provider)) {
    cfg.apiKey = await getApiKey(context, cfg.provider) || '';
  } else {
    cfg.apiKey = '';
  }
  return cfg;
}

// Get API key from VS Code secrets storage (encrypted).
export async function getApiKey(context, provider) {
  return await sk.getSecretApiKey(context, provider);
}

// Save API key to VS Code secrets storage (encrypted).
export async function setApiKey(context, key, provider) {
  await pp.changeProviderKey(context, provider, key);
}

// Delete API key from VS Code secrets storage.
export async function deleteApiKey(context, provider) {
  await pp.changeProviderKey(context, provider, null);
}

export function getOllamaUrl() {
  var cfg = getConfig();
  return String(cfg.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
}

export function getMaxIterations() {
  return getConfig().maxIterations;
}

export function shouldConfirmDangerous() {
  return getConfig().confirmDangerous;
}

export function isStreamingEnabled() {
  return getConfig().streaming;
}

export function shouldShowThinking() {
  return getConfig().showThinking;
}

// Update a VS Code setting.
export async function updateSetting(key, value, target) {
  await cs.updateCoderunSetting(key, value, target || vscode.ConfigurationTarget.Global);
  invalidateCache();
}

// Update multiple settings at once.
export async function updateSettings(settings, target) {
  await cs.updateCoderunSettings(settings, target || vscode.ConfigurationTarget.Global);
  invalidateCache();
}

// Check if a provider requires an API key.
export { needsApiKey };

// ============================================================
// MULTI-PROVIDER CONFIG STORAGE
// Stores provider non-sensitive settings (baseUrl, model, apiType)
// in VS Code globalState under coderun_provider_configs.
// API keys are strictly excluded from globalState.
// ============================================================

// Get all saved provider configurations from globalState.
export function getAllProviderConfigs(context) {
  return pp.getAllSavedProviderProfiles(context);
}

// Get a single provider's saved configuration.
export function getSavedProviderConfig(context, provider) {
  return pp.getSavedProviderProfile(context, provider);
}

// Save a provider's configuration without storing apiKey in globalState.
export async function saveProviderConfig(context, provider, config) {
  await pp.saveProviderProfile(context, provider, config);
}

// Delete a provider's saved configuration.
export async function deleteProviderConfig(context, provider) {
  await pp.deleteProviderProfile(context, provider);
}

// Get the API key for a specific provider strictly from secrets store.
export async function getProviderApiKey(context, provider) {
  return await getApiKey(context, provider);
}

// Build a full provider config for API calls by merging saved config with secrets.
export async function getProviderConfigByName(context, providerName, options) {
  var cfg = getConfig();
  var saved = getSavedProviderConfig(context, providerName) || {};
  var isCompatible = providerName.startsWith('compatible');
  var defaults = isCompatible ? PROVIDER_DEFAULTS.compatible : (PROVIDER_DEFAULTS[providerName] || PROVIDER_DEFAULTS.ollama);

  var apiType = saved.apiType || (cfg.provider === providerName && cfg.apiType) || (providerName === 'gemini' ? 'gemini' : 'openai');
  // IAM requires a saved Bedrock selection. A workspace setting cannot opt in on its own.
  if (providerName === 'bedrock') apiType = saved.apiType || 'openai';
  var apiKey = '';
  // Never send an unassigned legacy secret to another provider's endpoint.
  if (!options?.metadataOnly && needsApiKey(providerName, apiType)) {
    apiKey = await getApiKey(context, providerName) || '';
  }

  return {
    provider: providerName,
    baseUrl: saved.baseUrl || defaults.baseUrl,
    model: saved.model || '',
    agentProfile: cfg.agentProfile,
    autoResources: cfg.autoResources,
    resourcePreset: cfg.resourcePreset,
    taskTimeLimitSeconds: cfg.taskTimeLimitSeconds,
    requestBudget: cfg.requestBudget,
    tokenBudget: cfg.tokenBudget,
    providerConcurrency: cfg.providerConcurrency,
    enableTools: cfg.enableTools !== false,
    enableTts: cfg.enableTts !== false,
    maxIterations: cfg.maxIterations,
    streaming: cfg.streaming !== false,
    apiKey: apiKey,
    needsKey: needsApiKey(providerName, apiType),
    apiType: apiType,
    reasoningEffort: (saved.reasoningEffort !== undefined ? saved.reasoningEffort : cfg.reasoningEffort) || '',
    requestTimeoutMs: cfg.requestTimeoutMs || 120000
  };
}
