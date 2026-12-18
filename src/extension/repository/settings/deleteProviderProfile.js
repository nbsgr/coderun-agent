import { queueProfileWrite } from './queueProfileWrite.js';
import { STORAGE_KEYS } from '../../agents/config/constants.js';
import { readProfilesForWrite } from './readProfilesForWrite.js';

// Delete a provider's saved profile from globalState
export function deleteProviderProfile(context, provider) {
  function remove() {
    return removeProfile(context, provider);
  }
  return queueProfileWrite(remove);
}

async function removeProfile(context, provider) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !provider) {
    return false;
  }
  var all = readProfilesForWrite(context);
  delete all[provider];
  await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(all));
  return true;
}
