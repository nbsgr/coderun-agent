// ==========================================
// WORKSPACE HOOK DEFINITIONS AND LOCAL APPROVALS
// ==========================================
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as hv from '../../manager/hooks/hookValidator.js';

var storage;
var key = 'coderun.hooks.v1';
var records = [];
var logWrites = Promise.resolve();
var grants = new Set();
var suspended = new Map();

export function initialize(context) {
  storage = context?.workspaceState;
  grants = new Set(storage?.get(key, []) || []);
  records = storage?.get(key + '.logs', []) || [];
  suspended.clear();
}

export function approved(root, hook) {
  return grants.has(hv.fingerprint(root, hook));
}

// A queued or retried command may have been disabled or edited during an earlier hook.
export function unchanged(root, hook) {
  for (var candidate of read(root)) {
    if (candidate.id === hook.id) return hv.fingerprint(root, candidate) === hv.fingerprint(root, hook);
  }
  return false;
}

export function current(root, hook) {
  return hook.enabled && approved(root, hook) && unchanged(root, hook);
}

export async function approve(root, hook, previous) {
  if (previous) grants.delete(hv.fingerprint(root, previous));
  if (hook?.enabled) grants.add(hv.fingerprint(root, hook));
  await storage?.update(key, Array.from(grants));
}

export function suspend(id, hookId) {
  if (!suspended.has(id)) suspended.set(id, new Set());
  suspended.get(id).add(hookId);
}

export function paused(id, hookId) {
  return suspended.get(id)?.has(hookId) === true;
}

export function reset(id) {
  suspended.delete(id);
}

export function logs(root, args = {}) {
  var rows = [];
  for (var item of records) {
    if (item.root !== root || (args.hookId && item.hookId !== args.hookId) || (args.status && args.status !== item.status)) continue;
    rows.push(item);
    if (rows.length >= Math.min(100, Math.max(1, Number(args.limit) || 20))) break;
  }
  return rows;
}

export async function log(item) {
  records = [item, ...records.slice(0, 99)];
  var target = storage;
  var snapshot = records;
  function save() {
    return target?.update(key + '.logs', snapshot);
  }
  logWrites = logWrites.then(save, save);
  await logWrites;
}

export function read(root) {
  if (!root || !pa.isAbsolute(root)) throw new Error('Open a workspace folder first.');
  var dir = pa.join(root, '.coderun');
  var file = pa.join(dir, 'hooks.json');
  for (var location of [dir, file]) {
    var stat = fs.lstatSync(location, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error('Hook paths cannot be symbolic links.');
  }
  if (!fs.existsSync(file)) return [];
  if (!fs.statSync(file).isFile()) throw new Error('Expected a regular hook configuration file.');
  if (fs.statSync(file).size > 262144) throw new Error('Hook configuration exceeds 256 KiB.');
  var data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.hooks) || data.hooks.length > 64) throw new Error('Expected version 1 and up to 64 hooks.');
  var ids = new Set();
  var hooks = [];
  for (var entry of data.hooks) {
    var hook = hv.validate(entry);
    if (ids.has(hook.id)) throw new Error('Duplicate hook ID.');
    ids.add(hook.id);
    hooks.push(hook);
  }
  return hooks;
}

export function write(root, hooks, expected) {
  var content = JSON.stringify({ version: 1, hooks }, null, 2) + '\n';
  if (hooks.length > 64 || Buffer.byteLength(content) > 262144) throw new Error('Hook configuration too large.');
  if (JSON.stringify(read(root)) !== expected) throw new Error('Hooks changed during review. Refresh and retry.');
  var dir = pa.join(root, '.coderun');
  fs.mkdirSync(dir, { recursive: true });
  var temp = pa.join(dir, cr.randomUUID() + '.tmp');
  fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(temp, pa.join(dir, 'hooks.json'));
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
