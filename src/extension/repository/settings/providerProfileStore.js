// ==========================================
// PROVIDER PROFILE SETTINGS REPOSITORY
// ==========================================

import { STORAGE_KEYS } from '../../agents/config/constants.js';

// Read all non-secret provider endpoint profiles from globalState
export function getAllSavedProviderProfiles(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return {};
  }
  try {
    var raw = context.globalState.get(STORAGE_KEYS.PROVIDER_CONFIGS, '{}');
    var configs = JSON.parse(raw) || {};
    // Strip any legacy plaintext apiKey properties if present
    for (var k in configs) {
      if (configs[k] && configs[k].apiKey) {
        delete configs[k].apiKey;
      }
    }
    return configs;
  } catch (err) {
    console.warn('[REPO:PROVIDER] Failed to parse saved provider configs:', err ? err.message : err);
    return {};
  }
}

// Read one provider's saved endpoint profile
export function getSavedProviderProfile(context, provider) {
  var all = getAllSavedProviderProfiles(context);
  return all[provider] || null;
}

// Save one provider's non-secret profile (baseUrl, model, apiType)
export async function saveProviderProfile(context, provider, profile) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !provider) {
    return false;
  }
  var all = getAllSavedProviderProfiles(context);
  all[provider] = {
    baseUrl: (profile && profile.baseUrl) || '',
    model: (profile && profile.model) || '',
    apiType: (profile && profile.apiType) || 'openai'
  };
  await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(all));
  return true;
}

// Delete a provider's saved profile from globalState
export async function deleteProviderProfile(context, provider) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !provider) {
    return false;
  }
  var all = getAllSavedProviderProfiles(context);
  delete all[provider];
  await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(all));
  return true;
}
