// ==========================================
// RESERVE MODEL CAPACITY ACROSS ONE TASK TREE
// ==========================================
import * as capacity from './providerCapacity.js';
import * as tm from 'node:timers/promises';

function limit(message) {
  return Object.assign(new Error(message), { code: 'TASK_LIMIT' });
}

export function create(config) {
  var active = new Map();
  var deadline = config.taskTimeLimitSeconds > 0 ? Date.now() + config.taskTimeLimitSeconds * 1000 : Infinity;
  var childLimit = { economy: 1, balanced: 3 }[config.resourcePreset] || Infinity;

  function expired() {
    return Date.now() >= deadline;
  }

  function throttle(provider, delay) {
    capacity.throttle(provider, delay);
  }

  async function acquire(provider, estimate, child, signal) {
    var key = provider.baseUrl || provider.provider;
    while (true) {
      if (expired()) throw limit('Shared task time limit reached.');
      if (signal?.aborted || signal?.stopped || signal?.signal?.aborted) throw new Error('Request stopped');
      var cap = config.providerConcurrency;
      if ((!(cap > 0) || (active.get(key) || 0) < cap) && !capacity.reason(provider)) return reserve(provider, estimate, child);
      await tm.setTimeout(50);
    }
  }
  var budget = { requests: 0, tokens: 0, reserved: 0, workspaceRevision: 0,
    fileStamps: new Map(), writes: new Map(), owners: new Map(), observations: new Map(), assignments: new Set(), unknown: new Set(), expired, childLimit, acquire, throttle, reserve };

  function reserve(provider, estimate, child) {
    var key = provider.baseUrl || provider.provider;
    var count = active.get(key) || 0;
    var cost = Math.max(0, Math.ceil(Number(estimate) || 0));
    var allowance = Number(config.requestBudget) || 0;
    var tokenLimit = Number(config.tokenBudget) || 0;
    if (allowance > 0 && budget.requests + (child ? 1 : 0) >= allowance) throw limit('Shared request budget reached. Resume with a larger allowance.');
    if (tokenLimit > 0 && budget.tokens + budget.reserved + cost > tokenLimit * (child ? 0.85 : 1)) throw limit('Shared token budget reached. Reduce context or increase the allowance.');
    if (config.providerConcurrency > 0 && count >= config.providerConcurrency) throw new Error('Provider concurrency limit reached. Wait for active agents.');
    var complete = capacity.start(provider);
    active.set(key, count + 1);
    budget.requests++;
    budget.reserved += cost;
    var settled = false;
    function release(actual, success = true) {
      if (settled) return;
      settled = true;
      complete(success);
      active.set(key, active.get(key) - 1);
      budget.reserved -= cost;
      budget.tokens += Number(actual) > 0 ? Number(actual) : cost;
    }
    return release;
  }
  return budget;
}
