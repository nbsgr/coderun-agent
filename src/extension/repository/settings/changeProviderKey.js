import * as sk from './secretKeyStore.js';
import { queueProfileWrite } from './queueProfileWrite.js';
import { STORAGE_KEYS } from '../../agents/config/constants.js';
import { readProfilesForWrite } from './readProfilesForWrite.js';

// Explicit credential changes supersede any deferred migration for this provider.
export function changeProviderKey(context, provider, key) {
  async function change() {
    if (key !== null && !await sk.setSecretApiKey(context, key, provider)) throw new Error('Secret storage unavailable');
    if (provider && context?.globalState?.get && context.globalState.update) {
      var profiles = readProfilesForWrite(context);
      if (profiles[provider] && Object.hasOwn(profiles[provider], 'apiKey')) {
        delete profiles[provider].apiKey;
        await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(profiles));
      }
    }
    if (key === null && !await sk.deleteSecretApiKey(context, provider)) throw new Error('Secret storage unavailable');
  }
  return queueProfileWrite(change);
}
