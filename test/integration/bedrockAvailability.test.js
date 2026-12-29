import * as catalog from '../../src/extension/providers/bedrockCatalog.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sdk from '@aws-sdk/client-bedrock';
import * as br from '../../src/extension/providers/providerBedrock.js';
import * as access from '../../src/extension/providers/bedrockAvailability.js';
import * as env from '../helpers/testEnv.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as ms from '../../src/UI/manager/models/modelSelector.js';

var model = 'openai.gpt-6.2-sol';
var cfg = { provider: 'bedrock', baseUrl: 'us-east-1', apiKey: 'offline-secret', model: 'mantle/' + model };

function setup(t) {
  var state = { checks: [], saved: [], changes: 0 };
  function get() {
    return state.saved;
  }
  async function update(key, data) {
    state.saved = structuredClone(data);
  }
  function changed() {
    state.changes++;
  }
  state.context = { globalState: { get, update } };
  access.initialize(state.context, changed);
  async function send(command) {
    if (command instanceof sdk.ListInferenceProfilesCommand) {
      var arn = 'arn:aws:bedrock:us-west-2::foundation-model/' + model;
      return { inferenceProfileSummaries: [{ status: 'ACTIVE', inferenceProfileId: 'us.' + model, models: [{ modelArn: arn }] }] };
    }
    if (command instanceof sdk.ListFoundationModelsCommand) {
      return { modelSummaries: [{ modelId: 'amazon.denied' }, { modelId: 'amazon.pending' }] };
    }
    if (command instanceof sdk.GetInferenceProfileCommand) return { status: 'INACTIVE' };
    at.ok(command instanceof sdk.GetFoundationModelAvailabilityCommand);
    var id = command.input.modelId;
    state.checks.push(id);
    if (id === 'amazon.denied') return { authorizationStatus: 'NOT_AUTHORIZED' };
    if (id === 'amazon.pending') return { agreementAvailability: { status: 'PENDING' } };
    if (id !== model) throw new Error('Unsupported foundation ID');
    return { agreementAvailability: { status: 'AVAILABLE' }, authorizationStatus: 'AUTHORIZED',
      regionAvailability: state.regional || 'AVAILABLE', entitlementAvailability: 'AVAILABLE' };
  }
  async function mantle(url) {
    at.match(url, /\/v1\/models$/);
    return Response.json({ data: [{ id: model }, { id: 'vendor.unknown' }] });
  }
  t.mock.method(sdk.BedrockClient.prototype, 'send', send);
  t.mock.method(globalThis, 'fetch', mantle);
  return state;
}

async function verifyCache(t) {
  var state = setup(t);
  var report = {};
  var list = await br.listModels(cfg, report);
  at.deepEqual(list, [{ id: 'us.' + model }, { id: cfg.model }]);
  at.equal(state.checks.length, 4);
  at.equal(report.hidden.length, 3);
  at.equal(report.hidden[0].status, 'unavailable');
  at.equal(report.hidden[1].status, 'unverified');
  at.equal(report.hidden[2].status, 'unverified');
  at.ok(!JSON.stringify(state.saved).includes(cfg.apiKey));
  access.initialize(state.context);
  await br.listModels(cfg);
  at.equal(state.checks.length, 4);
  state.regional = 'NOT_AVAILABLE';
  report = { force: true };
  at.deepEqual(await br.listModels(cfg, report), []);
  at.equal(report.hidden[0].status, 'unverified');
  at.equal(state.checks.length, 8);
  await br.listModels({ ...cfg, apiKey: 'different-key' });
  await br.listModels({ ...cfg, baseUrl: 'us-west-2' });
  at.equal(state.checks.length, 16);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(86400001);
  await br.listModels(cfg);
  at.equal(state.checks.length, 20);
}

async function learnDenial(t) {
  var state = setup(t);
  await br.listModels(cfg);
  var message = 'Rate limit exceeded';
  async function generationFetch() {
    return Response.json({ error: { message, type: 'permission_denied_error', code: 'access_denied' } }, { status: 401 });
  }
  async function attempt() {
    await br.chat(cfg, [], [], { generationFetch }).next();
  }
  await at.rejects(attempt(), /Rate limit/);
  at.equal(state.changes, 0);
  message = model + ' is not available for this account.';
  await at.rejects(attempt(), /not available/);
  at.equal(state.changes, 1);
  access.initialize(state.context);
  at.deepEqual(await br.listModels(cfg), [{ id: 'us.' + model }]);
  at.equal((await br.listModels({ ...cfg, apiKey: 'other' })).length, 2);
}

function picker() {
  var dropdown = env.createVmMockElement('div');
  function getElementById(id) {
    return id === 'modelDropdownList' ? dropdown : null;
  }
  var previous = { ...ds.state };
  var oldWindow = globalThis.window;
  var oldDocument = globalThis.document;
  try {
    globalThis.document = { getElementById, createElement: env.createVmMockElement };
    globalThis.window = {};
    ds.state.selectedProvider = 'bedrock';
    ds.state.selectedModel = '';
    ds.state.modelsByProvider = { bedrock: [] };
    ds.state.bedrockHidden = [{ id: model, status: 'unavailable', reason: 'Denied' },
      { id: 'unknown', status: 'unverified', reason: 'No permission' }];
    ms.renderModelOptions();
    var items = dropdown.children[1].children[1];
    at.match(items.children[0].textContent, /No verified models.*No permission/);
    at.equal(items.children.length, 4);
    for (var group of Array.from(items.children).slice(2)) {
      at.equal(group.tagName.toLowerCase(), 'details');
      at.ok(!group.open);
      var row = group.children[1];
      if (row.dataset.model === 'unknown') at.equal(typeof row.onclick, 'function');
      else at.ok(!row.onclick);
    }
    at.equal(items.children[2].children[1].dataset.model, 'unknown');
    at.equal(ds.state.selectedModel, '');
  } finally {
    Object.assign(ds.state, previous);
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  }
}

async function verifyDiagnostics(t) {
  var state = setup(t);
  at.match(access.failureReason({ name: 'ThrottlingException' }), /throttled/);
  at.match(access.failureReason({ name: 'AbortError' }), /timed out/);
  at.match(access.failureReason({ status: 401 }), /credential/);
  at.ok(!access.failureReason(new Error(cfg.apiKey)).includes(cfg.apiKey));
  var nested = { error: { message: model + ' is not available for this account.' } };
  await access.observe(cfg, br.route(cfg), nested, catalog);
  at.equal(state.changes, 1);
  var report = { force: true };
  await br.listModels(cfg, report);
  for (var entry of report.hidden) {
    if (entry.id === cfg.model) {
      at.equal(entry.status, 'unavailable');
      return;
    }
  }
  at.fail('Missing account restriction');
}

ts.test('Bedrock distinguishes diagnostic failures and nested access denials', verifyDiagnostics);
ts.test('Bedrock checks each foundation once, scopes and expires metadata without inference', verifyCache);
ts.test('Bedrock remembers explicit Mantle denial separately from Runtime and other keys', learnDenial);
ts.test('Bedrock picker keeps hidden-only groups collapsed without auto-selecting them', picker);
