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

// Save one provider's non-secret profile (baseUrl, model, apiType, reasoningEffort)
export async function saveProviderProfile(context, provider, profile) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !provider) {
    return false;
  }
  var all = getAllSavedProviderProfiles(context);
  all[provider] = {
    baseUrl: (profile && profile.baseUrl) || '',
    model: (profile && profile.model) || '',
    apiType: (profile && profile.apiType) || 'openai',
    reasoningEffort: (profile && profile.reasoningEffort) || ''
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

// One-time migration: move any legacy plaintext apiKey in globalState into encrypted VS Code secrets
export async function migrateLegacyProviderApiKeys(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function' || !context.secrets) {
    return { migrated: 0 };
  }
  try {
    var raw = context.globalState.get(STORAGE_KEYS.PROVIDER_CONFIGS, '{}');
    var configs = JSON.parse(raw) || {};
    var migrated = 0;
    var modified = false;
    var keys = Object.keys(configs);
    for (var i = 0; i < keys.length; i++) {
      var prov = keys[i];
      var entry = configs[prov];
      if (entry && typeof entry.apiKey === 'string') {
        var legacyKey = entry.apiKey.trim();
        if (legacyKey && typeof context.secrets.get === 'function' && typeof context.secrets.store === 'function') {
          try {
            var existingSecret = await context.secrets.get('coderun.apiKey.' + prov);
            if (!existingSecret) {
              await context.secrets.store('coderun.apiKey.' + prov, legacyKey);
              migrated++;
            }
          } catch (secErr) {
            console.warn('[REPO:PROVIDER] Failed migrating legacy key for ' + prov + ':', secErr ? secErr.message : secErr);
          }
        }
        delete entry.apiKey;
        modified = true;
      }
    }
    if (modified && typeof context.globalState.update === 'function') {
      await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(configs));
    }
    return { migrated: migrated };
  } catch (err) {
    console.warn('[REPO:PROVIDER] Legacy API key migration skipped:', err ? err.message : err);
    return { migrated: 0 };
  }
}
