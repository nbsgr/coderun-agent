// ==========================================
// VERIFY LATE MODEL RESPONSES CANNOT CHANGE THE DROPDOWN
// ==========================================
import * as gt from '../fixtures/subagents/createGate.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from 'node:timers/promises';
import * as hs from '../../src/extension/manager/models/healthService.js';
import * as hc from '../../src/extension/manager/models/healthCache.js';

async function checkOwnership() {
  var previous = globalThis.fetch;
  var pending = [];
  var messages = [];
  var cfg = { provider: 'openai', baseUrl: 'https://fixture.invalid/v1', apiKey: 'test', model: 'one' };
  function request() {
    var deferred = gt.createGate();
    pending.push(deferred);
    return deferred.promise;
  }
  function postMessage(message) {
    messages.push(message);
    return true;
  }
  try {
    globalThis.fetch = request;
    at.notEqual(hc.buildHealthCacheKey(cfg), hc.buildHealthCacheKey({ ...cfg, model: 'two' }));
    var old = hs.checkProviderHealth({ postMessage }, cfg, null, null, { force: true });
    await tm.setImmediate();
    var latest = hs.checkProviderHealth({ postMessage }, cfg, null, null, { force: true });
    await tm.setImmediate();
    pending[1].resolve(Response.json({ data: [{ id: 'latest' }] }));
    await latest;
    pending[0].resolve(Response.json({ data: [{ id: 'old' }] }));
    at.equal(await old, null);
    at.equal(messages.length, 1);
    at.equal(hc.getCachedHealth(hc.buildHealthCacheKey(cfg)).webviewPayload.models[0].id, 'latest');
  } finally {
    globalThis.fetch = previous;
    hc.invalidateHealthCache();
  }
}
ts.test('only current discovery updates provider UI and cache', checkOwnership);
