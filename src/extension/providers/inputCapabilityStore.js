import * as crypto from 'node:crypto';
import * as policy from '../../UI/manager/models/attachmentSupport.js';

var key = 'coderun.inputCapabilities.v1';
var entries = new Map();
var storage;
var pending;
var writing = Promise.resolve();

export function initialize(context) {
  storage = context?.globalState;
  entries.clear();
  var saved = storage?.get?.(key);
  if (!Array.isArray(saved)) return;
  for (var pair of saved.slice(-4096)) {
    if (typeof pair?.[0] === 'string' && pair[1]?.declared && pair[1]?.observed) entries.set(pair[0], pair[1]);
  }
}

export function entry(config) {
  // URLs can contain credentials, tenant paths and query parameters.
  var endpoint = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  var digest = crypto.createHash('sha256').update(endpoint).digest('hex');
  var id = JSON.stringify([config.provider, digest, policy.family(config.provider, config.apiType), config.model]);
  var record = entries.get(id);
  if (record) entries.delete(id);
  else if (entries.size >= 4096) entries.delete(entries.keys().next().value);
  record ||= { declared: {}, observed: {} };
  entries.set(id, record);
  return record;
}

async function persist() {
  var snapshot = [];
  for (var pair of entries) {
    if (Object.keys(pair[1].declared).length || Object.keys(pair[1].observed).length) snapshot.push(pair);
  }
  try {
    await storage.update(key, snapshot);
  } catch {
    console.warn('[INPUTS] Could not save model capabilities. Using in-memory decisions.');
  }
}

function enqueue() {
  pending = null;
  writing = writing.then(persist);
  return writing;
}

export function flush() {
  return pending || writing;
}

export function save() {
  if (!storage?.update) return;
  pending ||= Promise.resolve().then(enqueue);
  return pending;
}
