import { queueProfileWrite } from './queueProfileWrite.js';
import { STORAGE_KEYS } from '../../agents/config/constants.js';
import { readProfilesForWrite } from './readProfilesForWrite.js';

// Save one provider's non-secret profile (baseUrl, model, apiType, reasoningEffort)
export function saveProviderProfile(context, provider, profile) {
  function save() {
    return writeProfile(context, provider, profile);
  }
  return queueProfileWrite(save);
}

async function writeProfile(context, provider, profile) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !provider) {
    return false;
  }
  var all = readProfilesForWrite(context);
  var legacy = all[provider]?.apiKey;
  all[provider] = {
    baseUrl: (profile && profile.baseUrl) || '',
    model: (profile && profile.model) || '',
    apiType: (profile && profile.apiType) || 'openai',
    reasoningEffort: (profile && profile.reasoningEffort) || ''
  };
  if (legacy) all[provider].apiKey = legacy;
  await context.globalState.update(STORAGE_KEYS.PROVIDER_CONFIGS, JSON.stringify(all));
  return true;
}
