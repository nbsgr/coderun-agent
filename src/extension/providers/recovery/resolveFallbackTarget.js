// ==========================================
// KEEP ENDPOINT, MODEL AND CREDENTIAL IDENTITY TOGETHER
// ==========================================
import * as cf from '../../agents/config/config.js';
import * as cn from '../../agents/config/constants.js';
import * as mc from '../modelClassifier.js';
import * as ic from '../inputCapabilities.js';

export function identity(config) {
  return JSON.stringify([config.provider, config.baseUrl, config.apiType, config.model]);
}

export async function resolve(context, target, source) {
  if (!target || !target.model || !target.baseUrl || !target.apiType || typeof target.provider !== 'string') return;
  if (!Object.hasOwn(cn.PROVIDER_DEFAULTS, target.provider) && !target.provider.startsWith('compatible:')) return;
  if (!URL.canParse(target.baseUrl)) return;
  var endpoint = new URL(target.baseUrl);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
  if (mc.extractModelModality(target.model) !== 'chat') return;
  var saved = cf.getSavedProviderConfig(context, target.provider);
  if (!saved || saved.model !== target.model) return;
  var config = await cf.getProviderConfigByName(context, target.provider);
  if (identity(config) !== identity(target) || (config.needsKey && !config.apiKey)) return;
  config.inputOverrides = cf.getConfig().inputCapabilities?.[config.provider + '/' + config.model];
  if (source.enableTools !== false && ic.resolve(config).tools === false) return;
  for (var key of ['sessionId', 'conversationId', 'chatId', 'countRequests', 'enableTools', 'toolLoading',
    'workingCeiling', 'tokenSaver', 'agentProfile', 'maxIterations', 'requestBudget', 'tokenBudget', 'providerConcurrency']) {
    if (source[key] !== undefined) config[key] = source[key];
  }
  return config;
}
