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
      if (configs[k] && typeof configs[k] === 'object') {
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

export { saveProviderProfile } from './saveProviderProfile.js';
export { deleteProviderProfile } from './deleteProviderProfile.js';
export { migrateLegacyProviderApiKeys } from './migrateLegacyProviderApiKeys.js';
export { changeProviderKey } from './changeProviderKey.js';
