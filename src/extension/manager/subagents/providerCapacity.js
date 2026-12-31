import * as os from 'node:os';

// Shared by task trees and editor requests in this extension host.
var hosts = new Map();
var local = new Set();
var observations = new Map();

function endpoint(config) {
  try {
    var url = new URL(config.baseUrl);
    var loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    return { key: loopback ? 'local:' + (url.port || url.protocol) : url.origin, loopback };
  } catch { return { key: config.provider, loopback: false }; }
}

export function observe(config, models) {
  var host = endpoint(config);
  if (!host.loopback || !Array.isArray(models)) return;
  var sizes = new Map();
  for (var model of models) {
    var bytes = model.size - model.size_vram;
    if (model.name && Number.isSafeInteger(bytes) && bytes >= 0) sizes.set(model.name, bytes);
  }
  observations.set(host.key, sizes);
}

function pool(config) {
  var host = endpoint(config);
  if (!hosts.has(host.key)) hosts.set(host.key, { ...host, active: 0, until: 0, recovering: false, generation: 0 });
  return hosts.get(host.key);
}

export function throttle(config, delay) {
  var state = pool(config);
  state.generation++;
  state.recovering = true;
  if (Number.isFinite(delay) && delay > 0) state.until = Math.max(state.until, Date.now() + delay);
}

export function reason(config, free = os.freemem()) {
  if (config.autoResources === false) return '';
  var state = pool(config);
  if (state.until > Date.now()) return 'Waiting for provider Retry-After';
  if (state.recovering && state.active) return 'Waiting for a successful provider request after throttling';
  if (!state.loopback || !local.size) return '';
  var sizes = observations.get(state.key);
  var cost = sizes?.get(config.model) ?? sizes?.get(config.model + ':latest');
  if (cost > free) return 'Observed model host memory exceeds available RAM';
  for (var job of local) {
    if (job.key === state.key && job.model === config.model) continue;
    if (cost == null || job.cost == null) return 'Avoiding simultaneous local model loads of unknown size';
    if (cost + job.cost > free) return 'Concurrent model memory demand exceeds available RAM';
  }
  return '';
}

export function start(config) {
  var state = pool(config);
  var generation = state.generation;
  var sizes = observations.get(state.key);
  var job = { key: state.key, model: config.model, cost: sizes?.get(config.model) ?? sizes?.get(config.model + ':latest') };
  state.active++;
  if (state.loopback) local.add(job);
  var done = false;
  function finish(success) {
    if (done) return;
    done = true;
    local.delete(job);
    state.active--;
    if (success && state.generation === generation && Date.now() >= state.until) state.recovering = false;
    if (!state.active && !state.recovering) hosts.delete(state.key);
  }
  return finish;
}
