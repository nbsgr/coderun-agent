// ==========================================
// VERIFY PROVIDER IDENTITY DURING ASYNCHRONOUS SECRET LOOKUP
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as gt from '../fixtures/subagents/createGate.js';
import * as hs from '../../src/extension/manager/models/healthService.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';

async function checkLookup() {
  var previous = globalThis.fetch;
  var gate = gt.createGate();
  var requests = [];
  function get() {
    return gate.promise;
  }
  function fetchModels(url) {
    requests.push(String(url));
    return Response.json({ data: [{ id: 'new' }] });
  }
  globalThis.fetch = fetchModels;
  try {
    var old = hs.checkProviderHealth(null, null, { secrets: { get } }, null, { provider: 'openai', force: true });
    var cfg = { provider: 'openai', baseUrl: 'https://new.invalid/v1', apiKey: 'fixture', model: 'new' };
    await hs.checkProviderHealth(null, cfg, null, null, { force: true });
    gate.resolve('fixture');
    at.equal(await old, null);
    at.equal(requests.length, 1);
  } finally {
    gate.resolve('fixture');
    globalThis.fetch = previous;
  }
}

async function rejectLateHealth(t) {
  var started = gt.createGate();
  var response = gt.createGate();
  async function fetchModels() {
    started.resolve();
    await response.promise;
    return Response.json({ data: [{ id: 'stale' }] });
  }
  t.mock.method(globalThis, 'fetch', fetchModels);
  var cfg = { provider: 'openai', baseUrl: 'https://late.invalid/v1', apiKey: 'fixture' };
  var old = hs.checkProviderHealth(null, cfg);
  await started.promise;
  try {
    var missing = await hs.checkProviderHealth(null, { ...cfg, apiKey: '' });
    at.equal(missing.webviewPayload.online, false);
  } finally {
    response.resolve();
  }
  at.equal(await old, null);
}

ts.test('clearing credentials invalidates earlier in-flight model discovery', rejectLateHealth);

function checkMetadata() {
  ds.state.modelContextWindows[ds.modelMetadataKey('shared', 'a')] = 100;
  ds.state.modelContextWindows[ds.modelMetadataKey('shared', 'b')] = 200;
  at.equal(ds.getModelContextWindow('shared', 'a'), 100);
  at.equal(ds.getModelContextWindow('shared', 'b'), 200);
}
ts.test('delayed credentials cannot revive a superseded endpoint', checkLookup);
ts.test('same model ID has independent provider limits', checkMetadata);
