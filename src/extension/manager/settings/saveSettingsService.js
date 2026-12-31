// saveSettingsService.js
// Validates and persists updated extension settings, subagent limits, and provider config.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as cf from '../../agents/config/config.js';
import * as hc from '../models/healthCache.js';
import * as hs from '../models/healthService.js';
import * as rs from './readSettingsService.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as dm from '../dictationManager.js';
import * as sc from '../dictation/sttControlService.js';
import * as tc from '../tts/ttsControlService.js';

// ==========================================
// SAVE EXTENSION SETTINGS
// ==========================================

function extractSettingsPatch(incoming) {
  var fields = [
    'provider', 'baseUrl', 'model', 'maxIterations', 'streaming', 'showThinking',
    'confirmDangerous', 'enableTools', 'enableStt', 'preloadDictationModel', 'dictationModelPath',
    'enableTts', 'ttsRate', 'ttsVoice',
    'subagentProvider', 'subagentModel', 'subagentMaxConcurrent',
    'subagentMaxIterations', 'subagentMaxDepth', 'apiType', 'reasoningEffort'
  ];
  var patch = {};
  for (var i = 0; i < fields.length; i++) {
    var key = fields[i];
    if (incoming[key] !== undefined) {
      patch[key] = incoming[key];
    }
  }
  if (incoming.dictationEngine === 'nemotron' || incoming.dictationEngine === 'tinyasr') {
    patch.dictationEngine = incoming.dictationEngine;
  }
  return patch;
}

export async function saveSettings(message, webview, extensionContext, statusBarItem) {
  if (!message || !message.settings) return;
  try {
    var settingsToUpdate = extractSettingsPatch(message.settings);
    await cf.updateSettings(settingsToUpdate, vscode.ConfigurationTarget.Global);

    try {
      var subagentMgr = await import('../../agents/subagents/subagentManager.js');
      // Provider and subagent settings are saved by separate panels.
      var limits = subagentMgr.getLimits();
      var defaults = subagentMgr.getSubagentDefaults();
      subagentMgr.configureLimits({
        maxConcurrent: settingsToUpdate.subagentMaxConcurrent ?? limits.maxConcurrent,
        maxIterations: settingsToUpdate.subagentMaxIterations ?? limits.maxIterations,
        maxDepth: settingsToUpdate.subagentMaxDepth ?? limits.maxDepth,
        timeoutMs: limits.timeoutMs
      });
      subagentMgr.configureSubagentDefaults({
        provider: settingsToUpdate.subagentProvider ?? defaults.provider,
        model: settingsToUpdate.subagentModel ?? defaults.model
      });
    } catch (limErr) {
      console.error('[SETTINGS] Failed to update subagent limits:', limErr ? limErr.message : limErr);
    }

    if (
      message.settings.provider !== undefined ||
      message.settings.baseUrl !== undefined ||
      message.settings.model !== undefined ||
      message.settings.apiType !== undefined ||
      message.settings.reasoningEffort !== undefined ||
      message.apiKey !== undefined
    ) {
      var savedProvider = message.settings.provider || cf.getConfig().provider;
      var existingSaved = cf.getSavedProviderConfig(extensionContext, savedProvider) || {};
      var savedBaseUrl = message.settings.baseUrl !== undefined
        ? message.settings.baseUrl
        : (existingSaved.baseUrl || cf.getConfig().baseUrl);
      var savedModelVal = message.settings.model !== undefined
        ? message.settings.model
        : (existingSaved.model || '');
      var savedApiType = message.settings.apiType || existingSaved.apiType || cf.getConfig().apiType || 'openai';
      var savedReasoningEffort = message.settings.reasoningEffort !== undefined
        ? String(message.settings.reasoningEffort || '')
        : (existingSaved.reasoningEffort !== undefined ? String(existingSaved.reasoningEffort || '') : (cf.getConfig().reasoningEffort || ''));
      var resolvedApiKey = '';

      if (message.apiKey !== undefined && message.apiKey !== null) {
        if (message.apiKey === '') {
          await cf.deleteApiKey(extensionContext, savedProvider);
        } else if (message.apiKey !== '••••••••') {
          await cf.setApiKey(extensionContext, message.apiKey, savedProvider);
          resolvedApiKey = message.apiKey;
        } else {
          try {
            resolvedApiKey = await cf.getApiKey(extensionContext, savedProvider) || '';
          } catch (keyErr) {
            console.debug('[SETTINGS] Error reading stored key:', keyErr ? keyErr.message : keyErr);
          }
        }
      }

      await cf.saveProviderConfig(extensionContext, savedProvider, {
        baseUrl: savedBaseUrl,
        apiKey: resolvedApiKey,
        model: savedModelVal,
        apiType: savedApiType,
        reasoningEffort: savedReasoningEffort
      });

      if (extensionContext && extensionContext.globalState) {
        if (message.settings.provider !== undefined && savedProvider) {
          await sm.setSelectedProvider(extensionContext, savedProvider);
        }
        if (message.settings.model !== undefined || message.settings.provider !== undefined) {
          await sm.setSelectedModel(extensionContext, savedModelVal);
        }
      }

      var overrideCfg = await cf.getProviderConfigByName(extensionContext, savedProvider);
      overrideCfg.provider = savedProvider;
      if (savedBaseUrl) overrideCfg.baseUrl = savedBaseUrl;
      if (message.settings.model !== undefined) overrideCfg.model = message.settings.model;
      if (savedApiType) overrideCfg.apiType = savedApiType;
      overrideCfg.reasoningEffort = savedReasoningEffort;
      if (resolvedApiKey) overrideCfg.apiKey = resolvedApiKey;

      hc.invalidateHealthCache(overrideCfg.provider);
      await hs.checkProviderHealth(webview, overrideCfg, extensionContext, statusBarItem, { force: true });
    }

    if (settingsToUpdate.enableStt === false) {
      await sc.unloadSttRuntime();
    } else if (settingsToUpdate.enableStt === true && cf.getConfig().preloadDictationModel === true && !dm.isDictationModelLoaded()) {
      // Only preload automatically when user already cached the model locally; never silently download
      if (cf.getConfig().dictationEngine === 'tinyasr' && sc.isSttModelCachedOnDisk(extensionContext, undefined, 'tinyasr')) {
        dm.initializeDictationOnStartup(extensionContext, { allowDownload: false }).then(function onSavePreloadDone() {
          sc.sendSttState(null, extensionContext);
        }).catch(function onSavePreloadErr(err) {
          console.warn('[STT] Cached preload after settings save skipped:', err ? err.message : err);
        });
      }
    }

    await rs.sendCurrentSettings(webview, extensionContext);
    tc.sendTtsState(null);
    sc.sendSttState(null, extensionContext);
  } catch (e) {
    console.error('[SETTINGS] Failed to save settings:', e);
    vscode.window.showErrorMessage('Failed to save settings: ' + (e ? e.message : String(e)));
  }
}
