import { queueProfileWrite } from './queueProfileWrite.js';
import { STORAGE_KEYS } from '../../agents/config/constants.js';

// One-time migration: move any legacy plaintext apiKey in globalState into encrypted VS Code secrets
export function migrateLegacyProviderApiKeys(context) {
  function migrate() {
    return migrateProfiles(context);
  }
  return queueProfileWrite(migrate);
}

async function migrateProfiles(context) {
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
        if (legacyKey) {
          if (typeof context.secrets.get !== 'function') continue;
          try {
            var existingSecret = await context.secrets.get('coderun.apiKey.' + prov);
            if (!existingSecret || !existingSecret.trim()) {
              if (typeof context.secrets.store !== 'function') continue;
              await context.secrets.store('coderun.apiKey.' + prov, legacyKey);
              migrated++;
            }
          } catch (secErr) {
            console.warn('[REPO:PROVIDER] Migration deferred for ' + prov);
            continue;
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
