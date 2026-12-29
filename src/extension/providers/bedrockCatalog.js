import * as ids from './bedrockModelIds.js';
import * as access from './bedrockAvailability.js';
import * as aws from '../../UI/manager/models/bedrockEndpoint.js';

export function endpoint(config) {
  var parsed = aws.parseEndpoint(config.baseUrl);
  if (!parsed) throw new Error('Select a valid AWS Bedrock region in settings.');
  return parsed;
}

export async function bearer(options) {
  if (options.token) return options.token.token;
  var generator = await import('@aws/bedrock-token-generator');
  var provideToken = generator.getTokenProvider({ region: options.region, credentials: options.credentials });
  return await provideToken();
}

export async function clientOptions(config) {
  var region = endpoint(config).region;
  var options = { region, maxAttempts: 2, requestHandler: { connectionTimeout: 10000 }, ignoreConfiguredEndpointUrls: true };
  if (config.apiType === 'aws-iam') {
    var credentials = await import('@aws-sdk/credential-providers');
    options.credentials = credentials.fromNodeProviderChain();
    options.authSchemePreference = ['sigv4'];
  } else {
    if (!config.apiKey) throw new Error('Enter a Bedrock API key or select AWS credentials.');
    options.token = { token: config.apiKey };
    options.authSchemePreference = ['httpBearerAuth'];
  }
  return options;
}

async function profiles(client, sdk, signal) {
  var items = [];
  var nextToken;
  var seen = new Set();
  do {
    var page = await client.send(new sdk.ListInferenceProfilesCommand({
      typeEquals: 'SYSTEM_DEFINED', nextToken
    }), { abortSignal: signal });
    for (var profile of page.inferenceProfileSummaries || []) {
      if (profile.status === 'ACTIVE' && profile.inferenceProfileId) {
        items.push({ id: profile.inferenceProfileId, foundation: ids.profileFoundation(profile), profile: true });
      }
    }
    nextToken = page.nextToken;
    if (nextToken && seen.has(nextToken)) throw new Error('Repeated Bedrock profile page.');
    seen.add(nextToken);
  } while (nextToken);
  return items;
}

async function recoverProfiles(client, sdk, options, saved, signal, models, warnings) {
  var pending = [];
  var candidates = [];
  for (var id of ids.profileCandidates(options.region, saved)) {
    if (models.has(id)) continue;
    candidates.push(id);
    pending.push(client.send(new sdk.GetInferenceProfileCommand({ inferenceProfileIdentifier: id }), { abortSignal: signal }));
  }
  var results = await Promise.allSettled(pending);
  var denied = false;
  for (var index = 0; index < results.length; index++) {
    var result = results[index];
    if (result.status === 'rejected') {
      if (discoveryDenied(result)) {
        denied = true;
        var candidate = candidates[index];
        models.set(candidate, { id: candidate, profile: true, restricted: true });
      }
      continue;
    }
    var profile = result.value;
    if (profile.status === 'ACTIVE' && profile.inferenceProfileId) {
      var profileId = profile.inferenceProfileId;
      models.set(profileId, { id: profileId, profile: true, foundation: ids.profileFoundation(profile) });
    }
  }
  if (denied) warnings.push('GetInferenceProfile denied. Documented Runtime profiles are listed separately as unverified.');
}

async function regionalModels(client, sdk, signal) {
  var result = await client.send(new sdk.ListFoundationModelsCommand({
    byOutputModality: 'TEXT', byInferenceType: 'ON_DEMAND'
  }), { abortSignal: signal });
  var items = [];
  for (var model of result.modelSummaries || []) {
    if (model.modelId && !ids.requiresProfile(model.modelId) && model.modelLifecycle?.status !== 'LEGACY') {
      items.push({ id: model.modelId, foundation: model.modelId, supports_image: model.inputModalities?.includes('IMAGE'),
        streaming: model.responseStreamingSupported });
    }
  }
  return items;
}

async function mantleModels(options, signal) {
  var key = await bearer(options);
  var region = options.region;
  var response = await fetch('https://bedrock-mantle.' + region + '.api.aws/v1/models', {
    headers: { Authorization: 'Bearer ' + key }, signal, redirect: 'error'
  });
  if (!response.ok) {
    var error = new Error('Mantle discovery failed');
    error.status = response.status;
    throw error;
  }
  var payload = await response.json();
  var items = [];
  for (var model of payload.data || []) {
    if (model.id && !ids.requiresProfile(model.id)) items.push({ id: 'mantle/' + model.id, foundation: model.id });
  }
  return items;
}

function discoveryDenied(result) {
  return result.status === 'rejected' && (result.reason?.name === 'AccessDeniedException' || result.reason?.$metadata?.httpStatusCode === 403);
}

export async function listModels(config, report = {}) {
  var options = await clientOptions(config);
  var sdk = await import('@aws-sdk/client-bedrock');
  var client = new sdk.BedrockClient(options);
  var signal = AbortSignal.timeout(18000);
  var models = new Map();
  try {
    var preferMantle = endpoint(config).mantle;
    var sources = [profiles(client, sdk, signal), regionalModels(client, sdk, signal)];
    sources.push(mantleModels(options, signal));
    var results = await Promise.allSettled(sources);
    var errors = [];
    var labels = ['ListInferenceProfiles', 'ListFoundationModels', 'Mantle /v1/models'];
    report.warnings = errors;
    for (var result of results) {
      if (result.status === 'rejected') {
        errors.push(labels[results.indexOf(result)] + ' - ' + access.failureReason(result.reason));
        continue;
      }
      for (var item of result.value) {
        if (!/embed|rerank|stable-diffusion|image-generator|nova-(canvas|reel)|\.titan-image/i.test(item.id)) {
          if (preferMantle && result === results[1]) item.id = 'runtime/' + item.id;
          models.set(item.id, item);
        }
      }
    }
    if (discoveryDenied(results[0]) || results[0].status === 'fulfilled') {
      await recoverProfiles(client, sdk, options, config.model, signal, models, errors);
    }
    var runtime = new Set();
    for (var entry of models.values()) {
      if (!entry.id.startsWith('mantle/') && entry.foundation) runtime.add(entry.foundation);
    }
    for (var item of models.values()) {
      if (item.id.startsWith('mantle/')) item.foundation = ids.mantleFoundation(item.foundation, runtime);
    }
    await access.restoreRoutes(options, models, preferMantle);
    var restricted = results.some(discoveryDenied);
    if (!models.size && errors.length && !(restricted && config.model)) {
      throw new Error('Bedrock discovery failed in ' + options.region + '. Check credentials and ListFoundationModels / ListInferenceProfiles permissions. ' + errors.join(', '));
    }
    // A saved selection is not evidence of availability.
    if (config.model && !models.has(config.model)) {
      var raw = config.model.replace(/^(runtime|mantle)\//, '');
      var profile = ids.isProfile(raw);
      var mantle = config.model.startsWith('mantle/') || (preferMantle && !profile && !config.model.startsWith('runtime/'));
      var manual = mantle ? 'mantle/' + raw : preferMantle && !profile ? 'runtime/' + raw : raw;
      if (!models.has(manual) && !ids.requiresProfile(raw)) models.set(manual, { id: manual, profile });
    }
    return await access.filter(client, sdk, options, Array.from(models.values()), report);
  } finally {
    client.destroy();
  }
}
