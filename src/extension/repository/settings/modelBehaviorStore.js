// ==========================================
// LOCAL AGGREGATES ONLY. NO PROMPTS, KEYS OR ENDPOINTS
// ==========================================
import * as cr from 'node:crypto';

var storage;
var scores = new Map();
var pending = Promise.resolve();
var key = 'coderun.modelBehavior.v1';

function identity(config) {
  var parts = [config.provider, config.baseUrl, config.apiType, config.model];
  return cr.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function initialize(context) {
  storage = context?.globalState;
  scores = new Map();
  var saved = storage?.get?.(key);
  if (!Array.isArray(saved)) return;
  for (var row of saved.slice(-128)) {
    if (!Array.isArray(row) || !/^[0-9a-f]{64}$/.test(row[0]) || !Number.isInteger(row[1])) continue;
    if (row[1] > 0 && row[1] <= 8) scores.set(row[0], row[1]);
  }
}

function save() {
  var target = storage;
  if (!target?.update) return pending;
  var data = Array.from(scores);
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
  if (next) scores.set(id, next);
  if (scores.size > 128) scores.delete(scores.keys().next().value);
  return save();
}

export function reset() {
  scores.clear();
  return save();
}

export function flush() {
  return pending;
}
