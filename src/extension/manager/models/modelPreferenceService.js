// modelPreferenceService.js
// Persists user-selected model, active provider, and pinned model preferences.
// Pure functions, traditional function declarations only.

import * as cf from '../../agents/config/config.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as pm from '../../repository/models/pinnedModelsStore.js';
import * as rs from '../settings/readSettingsService.js';

// ==========================================
// MODEL SELECTION & PINNED MODELS
// ==========================================

export async function saveSelectedModelPreference(message, webview, extensionContext) {
  if (message.model && extensionContext) {
    try {
      await sm.setSelectedModel(extensionContext, message.model);
    } catch (e) {
      console.error('[SETTINGS] Failed to save model:', e ? e.message : e);
    }
  }
  if (message.provider !== undefined && extensionContext) {
    try {
      await sm.setSelectedProvider(extensionContext, message.provider);
    } catch (e) {
      console.error('[SETTINGS] Failed to save provider:', e ? e.message : e);
    }
  }
  if (message.provider && message.model && extensionContext) {
    try {
      var existingCfg = cf.getSavedProviderConfig(extensionContext, message.provider) || {};
      existingCfg.model = message.model;
      await cf.saveProviderConfig(extensionContext, message.provider, existingCfg);
    } catch (e) {
      console.error('[SETTINGS] Failed to update provider model config:', e ? e.message : e);
    }
  }
  await rs.sendCurrentSettings(webview, extensionContext);
}

export async function savePinnedModelPreferences(message, extensionContext) {
  if (message.pinnedModels && extensionContext) {
    try {
      await pm.savePinnedModels(extensionContext, message.pinnedModels);
    } catch (e) {
      console.error('[SETTINGS] Failed to save pinned models:', e ? e.message : e);
    }
  }
}
