import * as path from 'node:path';
import * as journal from '../repository/modelJournal.js';
import * as policy from '../../UI/manager/models/attachmentSupport.js';
import * as classifier from './modelClassifier.js';

var root;
var snapshot = Symbol('selectedInputs');
var pending = new Set();
var warn;
var confirm;
var legacyKey = 'coderun.inputCapabilities.v1';

function location(provider, endpoint, family, model) {
  var directory = path.join(root || '.', journal.digest(JSON.stringify([provider, endpoint, family])));
  return {
    catalog: path.join(directory, 'models.jsonl'),
    file: path.join(directory, 'capabilities', journal.digest(String(model)) + '.jsonl')
  };
}

export function address(config) {
  var endpoint = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  return location(config.provider, journal.digest(endpoint), policy.family(config.provider, config.apiType), config.model);
}

function empty() {
  return { observed: {}, overrides: {}, declared: {} };
}

function validFlags(flags) {
  var clean = {};
  for (var key of policy.inputKeys) {
    if (typeof flags?.[key] === 'boolean') clean[key] = flags[key];
  }
  return clean;
}

async function migrate(context) {
  var marker = path.join(root, 'migration.jsonl');
  if ((await journal.page(marker)).rows.length) return;
  var pairs = context.globalState?.get?.(legacyKey) || [];
  for (var [id, record] of pairs) {
    var [provider, endpoint, family, model] = JSON.parse(id);
    var target = location(provider, endpoint, family, model);
    var state = empty();
    state.declared = validFlags(record.declared);
    state.unconfirmed = [];
    for (var kind of policy.inputKeys) {
      var old = record.observed?.[kind];
      if (old?.supported === false) state.unconfirmed.push(kind);
      if (old?.supported === true) state.observed[kind] = { supported: true, at: old.until - 604800000 || 0 };
    }
    await journal.change(target.file, 'import', importRecord);
  }
  await journal.change(marker, 'verified', markComplete);

  function importRecord(previous) {
    if (!previous) return state;
  }
  function markComplete(previous) {
    if (!previous) return { count: pairs.length };
  }
}

export async function initialize(context, notify, ask) {
  root = context?.globalStorageUri?.fsPath && path.join(context.globalStorageUri.fsPath, 'model-intelligence', 'v1', 'providers');
  warn = notify;
  confirm = ask;
  if (root) await migrate(context).catch(report);
}

function report(error) {
  console.warn('[INPUTS] Model intelligence storage unavailable', error.code || error.name);
  warn?.('Model intelligence could not be saved or loaded. Retry from Model Intelligence.');
}

export function entry(config) {
  if (!config || typeof config !== 'object') return { state: empty(), seq: 0 };
  var file = address(config).file;
  if (config[snapshot]?.file !== file) config[snapshot] = { file, state: empty(), seq: 0 };
  return config[snapshot];
}

export async function catalog(config, only) {
  var models = new Map();
  if (!root) return models;
  var cursor;
  do {
    var batch = await journal.page(address(config).catalog, cursor, 8);
    for (var row of batch.rows) {
      for (var item of row.state.models) {
        if (only && item.model !== only) continue;
        if (!models.has(item.model)) models.set(item.model, item);
        if (only) return models;
      }
    }
    cursor = batch.cursor;
  } while (cursor);
  return models;
}

export async function register(config, models) {
  if (!root) return;
  var items = new Map();
  for (var raw of models || []) {
    var model = typeof raw === 'string' ? raw : raw?.id || raw?.name || raw?.model;
    if (typeof model !== 'string' || !model || model.length > 2048) continue;
    items.set(model, { model, type: classifier.extractModelModality(raw), declared: policy.metadata(raw) });
  }
  var file = address(config).catalog;
  var changed = [];
  async function compare() {
    if (!changed.length) {
      var known = await catalog(config);
      for (var item of items.values()) {
        if (JSON.stringify(known.get(item.model)) !== JSON.stringify(item)) changed.push(item);
      }
    }
    if (changed.length) return { models: changed.splice(0, 64) };
  }
  do {
    await journal.change(file, 'discover', compare);
  } while (changed.length);
}

export async function load(config, strict = false) {
  var selected = entry(config);
  if (!root) return selected;
  try {
    var last = (await journal.page(selected.file)).rows[0];
    var metadata = (await catalog(config, config.model)).get(config.model);
    if ((last?.seq || 0) >= selected.seq) {
      selected.seq = last?.seq || 0;
      selected.state = last?.state || empty();
    }
    selected.metadata = metadata;
  } catch (error) {
    if (strict) throw error;
    report(error);
  }
  return selected;
}

export async function edit(config, op, changes, expected) {
  var selected = entry(config);
  function merge(previous, seq) {
    var state = previous || empty();
    if (op === 'reset') {
      if (expected !== seq) throw new Error('Model settings changed. Reload before resetting.');
      return { ...empty(), ignoreLegacy: true };
    }
    var changed = false;
    for (var key of policy.inputKeys) {
      if (!Object.hasOwn(changes, key)) continue;
      if (op === 'accepted') {
        if (state.observed[key]?.supported) continue;
        state.observed[key] = { supported: true, at: Date.now() };
      } else {
        var value = changes[key];
        if (value !== null && typeof value !== 'boolean') throw new Error('Invalid input setting');
        if (state.overrides[key] === value) continue;
        state.overrides[key] = value;
      }
      changed = true;
    }
    if (changed) return state;
  }
  if (!root) {
    if (op !== 'accepted') throw new Error('Model storage unavailable. Retry after reloading CodeRun.');
    var next = merge(selected.state, selected.seq);
    if (next) {
      selected.state = next;
      selected.seq++;
    }
    return selected;
  }
  var row = await journal.change(selected.file, { op, inputs: Object.keys(changes) }, merge);
  if (row && row.seq >= selected.seq) {
    selected.state = row.state;
    selected.seq = row.seq;
  }
  return selected;
}

export function track(task) {
  pending.add(task);
  function finish() {
    pending.delete(task);
  }
  task.catch(report).finally(finish);
  return task;
}

export function ask(config, result) {
  if (confirm) confirm(config, result).catch(report);
}

export async function flush() {
  await Promise.allSettled([...pending]);
}
