import * as ids from './bedrockModelIds.js';
import * as access from './bedrockAvailability.js';
import * as catalog from './bedrockCatalog.js';
import * as native from './bedrockConverse.js';
import * as anthropic from './providerAnthropic.js';
import * as responses from './providerResponses.js';
import * as compatible from './providerCompatible.js';

export { listModels } from './bedrockCatalog.js';

// Preserve the endpoint in the saved selection even after a restart.
export function route(config) {
  var endpoint = catalog.endpoint(config);
  var selected = config.model || '';
  var prefixed = /^(mantle|runtime)\//.test(selected);
  var model = selected.replace(/^(mantle|runtime)\//, '');
  if (!model) throw new Error('Select a Bedrock model or inference profile.');
  var profile = ids.isProfile(model);
  var mantle = prefixed ? selected.startsWith('mantle/') : endpoint.mantle && !profile;
  var family = ids.foundationId(model);
  if (ids.requiresProfile(family) && (!profile || mantle)) {
    throw new Error('Choose a Bedrock Runtime inference profile for ' + family + ', such as global.' + family + '.');
  }
  if (!config.apiKey && config.apiType !== 'aws-iam') throw new Error('Enter a Bedrock API key or select AWS credentials.');
  if (ids.requiresProfile(family)) {
    return { model, apiType: 'openai-responses', baseUrl: endpoint.runtimeUrl + '/openai/v1', bedrockResponses: true };
  }
  if (config.apiType === 'aws-iam' && !mantle) return { model, apiType: 'converse' };
  var host = mantle ? endpoint.mantleUrl : endpoint.runtimeUrl;
  if (family.startsWith('anthropic.claude-')) {
    return { model, apiType: 'anthropic', baseUrl: host + '/anthropic/v1' };
  }
  if (/^openai\.gpt-\d/.test(family)) {
    return { model, apiType: 'openai-responses', baseUrl: host + '/openai/v1' };
  }
  if (mantle || family.startsWith('zai.glm-')) {
    var path = !mantle || family.startsWith('google.gemma-4-') || family === 'xai.grok-4.3' ? '/openai/v1' : '/v1';
    return { model, apiType: 'openai', baseUrl: host + path };
  }
  return { model, apiType: 'converse' };
}

export async function* chat(config, messages, tools, opts) {
  var target = route(config);
  try {
    var received = false;
    for await (var chunk of stream(config, messages, tools, opts, target)) {
      if (chunk?.error) {
        await access.observe(config, target, chunk.error, catalog);
        yield chunk;
        return;
      }
      received = true;
      yield chunk;
    }
  } catch (err) {
    await access.observe(config, target, err, catalog);
    throw err;
  }
  if (received && !opts?.signal?.aborted) await access.observe(config, target, null, catalog);
}

async function* stream(config, messages, tools, opts, target) {
  var request = { ...config, ...target, bedrockResponses: target.bedrockResponses === true };
  if (config.apiType === 'aws-iam' && target.apiType !== 'converse') {
    request.apiKey = await catalog.bearer(await catalog.clientOptions(config));
  }
  switch (target.apiType) {
    case 'anthropic':
      yield* anthropic.chat(request, messages, tools, opts);
      return;
    case 'openai-responses':
      yield* responses.chat(request, messages, tools, opts);
      return;
    case 'openai':
      yield* compatible.streamCompatibleCompletions(request, messages, tools, opts);
      return;
    default:
      yield* native.chat({ ...config, model: target.model }, messages, tools, opts);
  }
}
