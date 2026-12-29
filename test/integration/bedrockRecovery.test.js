import * as at from 'node:assert/strict';
import * as ts from 'node:test';
import * as sdk from '@aws-sdk/client-bedrock';
import * as access from '../../src/extension/providers/bedrockAvailability.js';
import * as br from '../../src/extension/providers/providerBedrock.js';
import * as ids from '../../src/extension/providers/bedrockModelIds.js';

var cfg = { provider: 'bedrock', apiKey: 'offline', baseUrl: 'https://bedrock-mantle.us-east-1.api.aws/v1' };
var ergo = 'us.amazon.ergo-1.0';
var kimi = 'us.moonshotai.kimi-k3.1';

function denied() {
  var err = new Error('Sensitive account info');
  err.name = 'AccessDeniedException';
  throw err;
}

function restrictedCatalog(t, profiles) {
  var checks = [];
  var saved;
  function get() {
    return saved;
  }
  async function update(key, value) {
    saved = structuredClone(value);
  }
  var context = { globalState: { get, update } };
  access.initialize(context);
  async function send(command) {
    if (command instanceof sdk.ListInferenceProfilesCommand || command instanceof sdk.ListFoundationModelsCommand) denied();
    if (command instanceof sdk.GetInferenceProfileCommand) {
      var id = command.input.inferenceProfileIdentifier;
      if (!profiles) denied();
      if (id !== ergo && id !== kimi) return { status: 'INACTIVE', inferenceProfileId: id };
      return { status: 'ACTIVE', inferenceProfileId: id };
    }
    at.ok(command instanceof sdk.GetFoundationModelAvailabilityCommand);
    var model = command.input.modelId;
    checks.push(model);
    if (model === 'amazon.ergo-1.0' || model === 'moonshotai.kimi-k3.1') {
      return { regionAvailability: 'NOT_AVAILABLE' };
    }
    if (checks.length <= 46) denied();
    var error = new Error('Sensitive account info');
    error.name = 'ValidationException';
    throw error;
  }
  async function mantle(url, options) {
    at.equal(url, cfg.baseUrl + '/models');
    at.ok(!options.body && !options.method);
    var data = [{ id: 'qwen.qwen3-coder-480b-a35b-instruct' }, { id: 'deepseek.v3.1' }];
    for (var i = 2; i < 64; i++) data.push({ id: 'vendor.model-' + i });
    return Response.json({ data });
  }
  t.mock.method(sdk.BedrockClient.prototype, 'send', send);
  t.mock.method(globalThis, 'fetch', mantle);
  return { context, checks };
}

async function reproduce(t) {
  var state = restrictedCatalog(t, false);
  var report = {};
  at.deepEqual(await br.listModels(cfg, report), []);
  at.equal(state.checks.length, 64);
  at.ok(state.checks.includes('deepseek.v3-v1:0'));
  at.ok(state.checks.includes('qwen.qwen3-coder-480b-a35b-v1:0'));
  var missing = 0;
  var invalid = 0;
  var profiles = 0;
  for (var row of report.hidden) {
    at.equal(row.status, 'unverified');
    if (row.reason.includes('403')) missing++;
    if (row.reason.includes('model ID')) invalid++;
    if (row.reason.includes('profile suggestion')) profiles++;
  }
  at.deepEqual([missing, invalid, profiles], [46, 18, 4]);
  at.ok(!JSON.stringify(report).includes('Sensitive'));
}

async function recover(t) {
  var state = restrictedCatalog(t, true);
  var report = {};
  at.deepEqual(await br.listModels(cfg, report), []);
  at.equal(report.hidden.length, 66);
  at.ok(state.checks.includes('moonshotai.kimi-k3.1'));
  at.ok(state.checks.includes('amazon.ergo-1.0'));
  var history = [{ role: 'user', content: 'test' }];
  var tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }];
  async function generationFetch(url, options) {
    var body = JSON.parse(options.body);
    at.equal(body.tools.length, 1);
    at.ok(body.model === ergo || body.model === kimi);
    at.equal(String(url), 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/responses');
    var item = { type: 'function_call', call_id: 'call', id: 'fc_1', name: 'lookup', arguments: '{}' };
    var data = { type: 'response.completed', response: { status: 'completed', output: [item] } };
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  for (var model of [ergo, kimi]) {
    var calls = [];
    for await (var chunk of br.chat({ ...cfg, model }, history, tools, { generationFetch })) {
      if (chunk.tool_calls) calls.push(...chunk.tool_calls);
    }
    at.equal(calls[0].id, 'call');
  }
  access.initialize(state.context);
  at.deepEqual(await br.listModels(cfg, { force: true }), [{ id: ergo }, { id: kimi }]);
  at.deepEqual(await br.listModels({ ...cfg, apiKey: 'different' }), []);
}

function routes() {
  for (var model of ['amazon.ergo-1.0', 'moonshotai.kimi-k3.1', 'mantle/us.amazon.ergo-1.0']) {
    function invalid() {
      br.route({ ...cfg, model });
    }
    at.throws(invalid, /Runtime inference profile/);
  }
  at.equal(br.route({ ...cfg, model: 'mantle/google.gemma-3-4b-it' }).baseUrl, cfg.baseUrl);
  at.match(br.route({ ...cfg, model: 'mantle/xai.grok-4.3' }).baseUrl, /openai\/v1$/);
  at.equal(ids.mantleFoundation('google.gemma-4-31b', new Set()), null);
  at.equal(ids.mantleFoundation('moonshotai.kimi-k2-thinking', new Set()), 'moonshot.kimi-k2-thinking');
  at.equal(ids.profileFoundation({ models: [{ modelArn: 'foundation-model/a' }, { modelArn: 'foundation-model/b' }] }), null);
}

ts.test('Bedrock separates 46 denied lookups from 18 other failures without invoking models', reproduce);
ts.test('Bedrock resolves Ergo and Kimi profiles, streams tools and restores proven routes', recover);
ts.test('Bedrock validates Runtime profile requirements and endpoint-specific aliases', routes);
