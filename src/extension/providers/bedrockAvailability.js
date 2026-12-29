// Availability is control-plane metadata. Never invoke a model to populate the picker.
import * as ids from './bedrockModelIds.js';
import * as crypto from 'node:crypto';

var storage;
var onChange;
var records = new Map();
var revisions = new Map();
var writing = Promise.resolve();
var key = 'coderun.bedrockAvailability.v1';
var day = 86400000;

export function initialize(context, notify) {
  storage = context?.globalState;
  onChange = notify;
  records.clear();
  revisions.clear();
  var saved = storage?.get?.(key);
  if (!Array.isArray(saved)) return;
  for (var pair of saved.slice(-4096)) {
    if (typeof pair?.[0] === 'string' && pair[1]?.expires > Date.now()) records.set(pair[0], pair[1]);
  }
}

async function persist() {
  if (!storage) return;
  try {
    await storage.update(key, Array.from(records));
  } catch {
    console.warn('[BEDROCK] Could not persist model availability.');
  }
}

function save() {
  while (records.size > 4096) records.delete(records.keys().next().value);
  writing = writing.then(persist);
  return writing;
}

export async function scope(options) {
  var identity = options.token?.token;
  if (!identity) identity = (await options.credentials()).accessKeyId;
  if (!identity) throw new Error('Missing AWS credential identity.');
  return crypto.createHash('sha256').update(JSON.stringify([
    options.region, options.token ? 'key' : 'iam', identity
  ])).digest('hex');
}

function read(id) {
  var value = records.get(id);
  if (value?.expires > Date.now()) return value;
  records.delete(id);
  return null;
}

function result(status, reason, ttl) {
  return { status, reason, expires: Date.now() + (ttl || day) };
}

function classify(data) {
  if (data.regionAvailability === 'NOT_AVAILABLE') return result('regional', 'No direct regional availability.');
  var agreement = data.agreementAvailability?.status;
  if (data.authorizationStatus === 'NOT_AUTHORIZED') return result('unavailable', 'AWS has not authorized this model.');
  if (data.entitlementAvailability === 'NOT_AVAILABLE') return result('unavailable', 'No account entitlement.');
  if (agreement === 'PENDING') return result('unverified', 'Agreement pending.', 300000);
  if (agreement === 'ERROR' || agreement === 'NOT_AVAILABLE') return result('unavailable', 'Model agreement unavailable.');
  if (data.authorizationStatus === 'AUTHORIZED' && data.entitlementAvailability === 'AVAILABLE' &&
      agreement === 'AVAILABLE' && data.regionAvailability === 'AVAILABLE') {
    return result('available', 'AWS reports model availability.');
  }
  return result('unverified', 'Incomplete availability information.', 300000);
}

// Never expose AWS exception messages, account IDs or credentials to the picker.
export function failureReason(err) {
  var code = err?.$metadata?.httpStatusCode || err?.status;
  var name = err?.name;
  if (name === 'ExpiredTokenException' || name === 'UnrecognizedClientException' || name === 'InvalidSignatureException') {
    return 'Check AWS credential expiration and region.';
  }
  if (name === 'AccessDeniedException' || code === 403) return 'AWS denied the metadata request (403). Check permissions.';
  if (code === 401) return 'Check the AWS credential and region (authentication failed).';
  if (code === 429 || name === 'ThrottlingException') return 'AWS throttled the check. Refresh later.';
  if (code === 404 || name === 'ResourceNotFoundException') return 'AWS did not find this ID in the regional catalog.';
  if (name === 'ValidationException') return 'AWS did not accept the model ID for this check.';
  if (name === 'TimeoutError' || name === 'AbortError') return 'The AWS check timed out. Refresh to retry.';
  if (Number.isInteger(code)) return 'AWS returned HTTP ' + code + '.';
  if (name === 'CredentialsProviderError' || name === 'TokenProviderError') return 'Could not load AWS credentials.';
  return 'AWS metadata request failed. Check connectivity or try AWS credentials.';
}

async function lookup(client, sdk, modelId, signal) {
  try {
    var data = await client.send(new sdk.GetFoundationModelAvailabilityCommand({ modelId }), { abortSignal: signal });
    return classify(data);
  } catch (err) {
    return result('unverified', 'GetFoundationModelAvailability - ' + failureReason(err), 300000);
  }
}

function routeKey(scopeId, mantle, model) {
  return scopeId + (mantle ? '/mantle/' : '/runtime/') + model.replace(/^(runtime|mantle)\//, '');
}

// Keep successful user requests visible if a later list request is restricted.
// The cache key includes the credential, source region and exact inference route.
export async function restoreRoutes(options, models, preferMantle) {
  var prefix = await scope(options) + '/';
  for (var key of records.keys()) {
    if (!key.startsWith(prefix) || !read(key)) continue;
    var route = key.slice(prefix.length);
    var mantle = route.startsWith('mantle/');
    if (!mantle && !route.startsWith('runtime/')) continue;
    var raw = route.slice(route.indexOf('/') + 1);
    if (!/^[a-z0-9][a-z0-9.:-]+$/i.test(raw)) continue;
    var profile = ids.isProfile(raw);
    var id = mantle || (preferMantle && !profile) ? route : raw;
    if (!models.has(id)) models.set(id, { id, profile });
  }
}

export async function filter(client, sdk, options, items, report) {
  var prefix = await scope(options);
  var revision = (revisions.get(prefix) || 0) + 1;
  revisions.set(prefix, revision);
  var checks = new Map();
  var queue = [];
  var signal = AbortSignal.timeout(30000);
  for (var item of items) {
    var id = item.foundation;
    if (!id || checks.has(id)) continue;
    var cached = !report.force && read(prefix + '/foundation/' + id);
    checks.set(id, cached);
    if (!cached) queue.push(id);
  }
  async function worker() {
    while (queue.length && !signal.aborted && revisions.get(prefix) === revision) {
      var modelId = queue.shift();
      var value = await lookup(client, sdk, modelId, signal);
      checks.set(modelId, value);
      if (revisions.get(prefix) === revision) records.set(prefix + '/foundation/' + modelId, value);
    }
  }
  var workers = [];
  var count = Math.min(4, queue.length);
  for (var i = 0; i < count; i++) workers.push(worker());
  await Promise.all(workers);
  var available = [];
  report.hidden = [];
  report.expires = Date.now() + day;
  for (var entry of items) {
    var observed = read(routeKey(prefix, entry.id.startsWith('mantle/'), entry.id));
    var metadata = checks.get(entry.foundation);
    // A completed request proves this exact profile works even when direct
    // foundation-model eligibility is missing. An explicit invocation denial replaces it.
    var check = observed || metadata || result('unverified', entry.foundation
      ? 'The verification window expired. Refresh to retry.' : 'No confirmed foundation model match.', 300000);
    if (!observed && entry.restricted) {
      check = result('unverified', 'Runtime profile suggestion. AWS denied the profile check.', 300000);
    }
    if (!observed && entry.foundation === null && entry.id.startsWith('mantle/')) {
      check = result('unverified', 'Mantle-only model. No Runtime availability check exists.');
    }
    var status = check.status;
    var reason = check.reason;
    if (!observed && entry.profile && ids.requiresProfile(ids.foundationId(entry.id)) && status === 'unavailable') {
      status = 'unverified';
      reason = 'Foundation model metadata does not confirm cross-region inference access.';
    }
    if (status === 'regional') {
      status = entry.profile || entry.id.startsWith('mantle/') ? 'unverified' : 'unavailable';
      if (status === 'unverified') reason = 'Direct regional status does not confirm this route.';
    }
    report.expires = Math.min(report.expires, check.expires);
    if (status === 'available') {
      var model = { ...entry };
      delete model.foundation;
      delete model.profile;
      delete model.restricted;
      available.push(model);
    } else {
      report.hidden.push({ id: entry.id, status, reason });
    }
  }
  if (workers.length) await save();
  return available;
}

// Only learn explicit account restrictions or successful user requests, never throttling or generic 401s.
export async function observe(config, target, error, catalog) {
  if (!storage) return;
  var message = [error?.message, error?.error?.message, error?.cause?.message,
    typeof error === 'string' ? error : ''].join(' ');
  if (error && !/not available (?:for|to) (?:this|your) account|account (?:does not|doesn't) have access to (?:this|the) model/i.test(message)) return;
  try {
    var prefix = await scope(await catalog.clientOptions(config));
    var id = routeKey(prefix, target.baseUrl?.includes('bedrock-mantle.'), target.model);
    var previous = read(id);
    var status = error ? 'unavailable' : 'available';
    if (previous?.status === status && previous.expires > Date.now() + day - 60000) return;
    records.set(id, result(status, error ? 'AWS denied this account access.' : 'Successful request.'));
    await save();
    if (onChange && previous?.status !== status) await onChange();
  } catch {
    console.warn('[BEDROCK] Could not update observed access.');
  }
}
