// ==========================================
// LOCAL AGGREGATES ONLY. NO PROMPTS, KEYS OR ENDPOINTS
// ==========================================
import * as cr from 'node:crypto';

var storage;
var scores = new Map();
var observations = new Map();
// Bound global state to the most recently observed endpoints. No prompt content.
var retention = 128;
var pending = Promise.resolve();
var key = 'coderun.modelBehavior.v1';

function identity(config) {
  var parts = [config.provider, config.baseUrl, config.apiType, config.model];
  return cr.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function initialize(context) {
  storage = context?.globalState;
  scores = new Map();
  observations.clear();
  var saved = storage?.get?.(key);
  if (!Array.isArray(saved)) return;
  for (var row of saved.slice(-retention)) {
    if (!Array.isArray(row) || !/^[0-9a-f]{64}$/.test(row[0]) || !Number.isInteger(row[1])) continue;
    if (row[1] >= 0) scores.set(row[0], row[1]);
    if (Array.isArray(row[2])) observations.set(row[0], row[2]);
  }
}

function save() {
  var target = storage;
  if (!target?.update) return pending;
  var data = [];
  for (var [id, value] of scores) data.push([id, value, observations.get(id) || []]);
  async function write() {
    await target.update(key, data);
  }
  function failed(error) {
    console.warn('[PROFILE] Could not save local behavior counters', error?.code || 'storage unavailable');
  }
  pending = pending.then(write).catch(failed);
  return pending;
}

export function score(config) {
  return scores.get(identity(config)) || 0;
}

export function adjust(config, delta) {
  var id = identity(config);
  var next = Math.min(8, Math.max(0, score(config) + delta));
  if (next === score(config)) return;
  scores.delete(id);
  if (next || observations.has(id)) scores.set(id, next);
  prune();
  return save();
}

function prune() {
  while (scores.size > retention) {
    var oldest = scores.keys().next().value;
    scores.delete(oldest);
    observations.delete(oldest);
  }
}

export function history(config) {
  return observations.get(identity(config)) || [];
}

export function record(config, capability, failed) {
  var id = identity(config);
  var rows = structuredClone(history(config));
  var entry;
  for (var row of rows) if (row.capability === capability) entry = row;
  if (!entry) {
    entry = { capability, attempts: 0, failures: 0, unresolved: 0 };
    rows.push(entry);
  }
  // Keep byte-sized evidence counters. Halving at saturation preserves the ratio.
  if (entry.attempts >= 255) {
    var retained = Math.floor(entry.attempts / 2);
    entry.failures = Math.round(entry.failures * retained / entry.attempts);
    entry.attempts = retained;
    entry.unresolved = Math.min(entry.unresolved, entry.failures);
  }
  entry.attempts++;
  if (failed) {
    entry.failures++;
    entry.unresolved++;
  } else entry.unresolved = 0;
  var successes = entry.attempts - entry.failures;
  if (entry.unresolved > 1 && entry.failures > successes) entry.adapt = true;
  else if (successes > entry.failures) entry.adapt = false;
  observations.set(id, rows);
  var old = score(config);
  scores.delete(id);
  scores.set(id, old);
  prune();
  return save();
}

export function resetModel(config) {
  var id = identity(config);
  observations.delete(id);
  scores.delete(id);
  return save();
}

export function reset() {
  observations.clear();
  scores.clear();
  return save();
}

export function flush() {
  return pending;
}
