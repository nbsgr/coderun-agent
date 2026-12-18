import { STORAGE_KEYS } from '../../agents/config/constants.js';

// Only internal writes may read legacy fields awaiting migration.
export function readProfilesForWrite(context) {
  return JSON.parse(context.globalState.get(STORAGE_KEYS.PROVIDER_CONFIGS, '{}') || '{}') || {};
}
