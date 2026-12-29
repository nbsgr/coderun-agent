import * as access from '../../src/extension/providers/bedrockAvailability.js';
import * as picker from '../../src/UI/manager/settings/bedrockRegions.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sdk from '@aws-sdk/client-bedrock';
import * as runtime from '@aws-sdk/client-bedrock-runtime';
import * as pm from '../../src/extension/providers/providerManager.js';
import * as br from '../../src/extension/providers/providerBedrock.js';
import * as cv from '../../src/extension/providers/bedrockConverse.js';
import * as catalog from '../../src/extension/providers/bedrockCatalog.js';

var config = {
  provider: 'bedrock', baseUrl: 'https://bedrock-runtime.ap-southeast-2.amazonaws.com',
  model: 'global.anthropic.claude-sonnet-5-6', apiKey: 'offline-test'
};
var tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }];
var history = [
  { role: 'system', content: 'Help' },
  { role: 'user', content: 'Investigate' },
  { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'lookup', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'a', content: 'found' }
];

async function collect(stream) {
  var chunks = [];
  for await (var chunk of stream) chunks.push(chunk);
  return chunks;
}

function authorized() {
  return { agreementAvailability: { status: 'AVAILABLE' }, authorizationStatus: 'AUTHORIZED',
    entitlementAvailability: 'AVAILABLE', regionAvailability: 'AVAILABLE' };
}

async function discovery(t) {
  access.initialize();
  var calls = 0;
  async function send(command) {
    if (command instanceof sdk.ListFoundationModelsCommand) {
      return { modelSummaries: [{ modelId: 'amazon.nova-pro-v1:0', inputModalities: ['TEXT', 'IMAGE'] }] };
    }
    if (command instanceof sdk.GetFoundationModelAvailabilityCommand) return authorized();
    if (command instanceof sdk.GetInferenceProfileCommand) return { status: 'INACTIVE' };
    calls++;
    if (!command.input.nextToken) return { nextToken: 'next' };
    return { inferenceProfileSummaries: [{ status: 'ACTIVE', inferenceProfileId: config.model }] };
  }
  async function mantle(url, options) {
    at.equal(url, 'https://bedrock-mantle.ap-southeast-2.api.aws/v1/models');
    at.equal(options.headers.Authorization, 'Bearer offline-test');
    return Response.json({ data: [{ id: 'openai.gpt-oss-20b' }] });
  }
  t.mock.method(sdk.BedrockClient.prototype, 'send', send);
  t.mock.method(globalThis, 'fetch', mantle);
  var provider = pm.createProvider(config);
  var models = await provider.listModels(config);
  at.equal(calls, 2);
  at.equal(models.length, 3);
  at.equal(models[0].id, config.model);
  at.equal(models[1].supports_image, true);
  at.equal(models[2].id, 'mantle/openai.gpt-oss-20b');
  at.equal(globalThis.fetch.mock.callCount(), 1);
  var iam = br.route({ ...config, apiType: 'aws-iam', model: 'mantle/anthropic.claude-opus-5' });
  at.equal(iam.baseUrl, 'https://bedrock-mantle.ap-southeast-2.api.aws/anthropic/v1');
}

async function verifyAuth() {
  var options = await catalog.clientOptions(config);
  var checked = false;
  async function handle(request) {
    at.equal(request.hostname, 'bedrock.ap-southeast-2.amazonaws.com');
    at.equal(request.headers.Authorization, 'Bearer offline-test');
    checked = true;
    throw new Error('offline');
  }
  var client = new sdk.BedrockClient({ ...options, requestHandler: { handle } });
  try {
    await at.rejects(client.send(new sdk.ListFoundationModelsCommand({})), /offline/);
    at.ok(checked);
    checked = false;
    await at.rejects(client.send(new sdk.GetFoundationModelAvailabilityCommand({ modelId: 'amazon.nova-pro-v1:0' })), /offline/);
    at.ok(checked);
  } finally {
    client.destroy();
  }
  await at.rejects(br.listModels({ ...config, baseUrl: 'https://example.org' }), /valid AWS/);
  await at.rejects(br.listModels({ ...config, apiKey: '' }), /API key/);
}

async function claude(t) {
  async function fetchClaude(url, options) {
    at.equal(url, config.baseUrl + '/anthropic/v1/messages');
    at.equal(options.headers['x-api-key'], config.apiKey);
    var body = JSON.parse(options.body);
    at.equal(body.tools[0].input_schema.type, 'object');
    at.equal(body.messages.at(-1).content[0].tool_use_id, 'a');
    var start = { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'lookup', id: 'b' } };
    var delta = { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } };
    return new Response('data: ' + JSON.stringify(start) + '\n\ndata: ' + JSON.stringify(delta) + '\n\n');
  }
  t.mock.method(globalThis, 'fetch', fetchClaude);
  var chunks = await collect(br.chat(config, history, tools));
  at.equal(chunks[0].tool_calls[0].id, 'b');
  at.equal(chunks[1].tool_calls[0].function.arguments, '{}');
  at.equal(br.route({ ...config, model: 'global.anthropic.claude-opus-5-6' }).apiType, 'anthropic');
}

async function gpt() {
  var model = 'global.openai.gpt-6.3-astra';
  async function generationFetch(url, options) {
    at.equal(String(url), config.baseUrl + '/openai/v1/responses');
    var body = JSON.parse(options.body);
    at.equal(body.model, model);
    at.equal(body.tools[0].name, 'lookup');
    at.equal(body.input.at(-1).call_id, 'a');
    var item = { type: 'function_call', call_id: 'b', id: 'fc_1', name: 'lookup', arguments: '{}' };
    var done = { type: 'response.completed', response: { status: 'completed', output: [item] } };
    return new Response('data: ' + JSON.stringify(done) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  var chunks = await collect(br.chat({ ...config, model }, history, tools, { generationFetch }));
  at.equal(chunks[0].tool_calls[0].id, 'b');
  var mantle = br.route({ ...config, model: 'mantle/openai.gpt-6.3-astra' });
  at.equal(mantle.baseUrl, 'https://bedrock-mantle.ap-southeast-2.api.aws/openai/v1');
  at.equal(mantle.model, 'openai.gpt-6.3-astra');
}

async function converse(t) {
  async function* events() {
    yield { contentBlockStart: { contentBlockIndex: 2, start: { toolUse: { toolUseId: 'b', name: 'lookup' } } } };
    yield { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: '{}' } } } };
    yield { messageStop: { stopReason: 'tool_use' } };
    yield { metadata: { usage: { inputTokens: 4, outputTokens: 2, cacheReadInputTokens: 3 } } };
  }
  async function send(cmd) {
    at.equal(cmd.input.messages.at(-1).content[0].toolResult.toolUseId, 'a');
    at.equal(cmd.input.toolConfig.tools[0].toolSpec.name, 'lookup');
    return { stream: events() };
  }
  t.mock.method(runtime.BedrockRuntimeClient.prototype, 'send', send);
  var chunks = await collect(br.chat({ ...config, model: 'amazon.nova-pro-v1:0' }, history, tools));
  at.equal(chunks[0].tool_calls[0].index, 0);
  at.equal(chunks[1].tool_calls[0].function.arguments, '{}');
  at.equal(chunks[2].usage.cached_input_tokens, 3);
  await at.rejects(collect(cv.parseStream([])), /messageStop/);
  await at.rejects(collect(cv.parseStream([{ throttlingException: { message: 'limited' } }])), /limited/);
}

ts.test('Bedrock discovers Runtime profiles across pages and separates Mantle models', discovery);
ts.test('Bedrock signs SDK requests with the selected credential and validates regions', verifyAuth);
ts.test('Bedrock Claude Messages streams tool arguments and replays results', claude);
ts.test('Bedrock GPT Responses sends tools and replays results', gpt);
ts.test('Bedrock Converse streams tools, usage, and errors', converse);

async function partialDiscovery(t) {
  access.initialize();
  async function denied() {
    var error = new Error('Missing list permissions');
    error.name = 'AccessDeniedException';
    throw error;
  }
  async function available() {
    return Response.json({ data: [{ id: 'openai.gpt-oss-20b' }] });
  }
  t.mock.method(sdk.BedrockClient.prototype, 'send', denied);
  t.mock.method(globalThis, 'fetch', available);
  var report = {};
  var models = await br.listModels({ ...config, model: '' }, report);
  at.deepEqual(models, []);
  at.equal(report.warnings.length, 3);
  at.match(report.warnings[0], /ListInferenceProfiles.*403/);
  at.match(report.warnings[1], /ListFoundationModels.*403/);
  at.equal(sdk.BedrockClient.prototype.send.mock.calls.at(-1).arguments[0].input.modelId, 'openai.gpt-oss-20b-1:0');
  at.equal(report.hidden.length, 3);
  at.match(report.hidden[1].reason, /profile suggestion/);
  at.match(report.hidden[2].reason, /profile suggestion/);
  at.equal(report.hidden[0].id, 'mantle/openai.gpt-oss-20b');
  at.equal(report.hidden[0].status, 'unverified');
  at.match(report.hidden[0].reason, /permission/);
}

async function completions() {
  async function generationFetch(url, options) {
    at.equal(String(url), 'https://bedrock-mantle.ap-southeast-2.api.aws/v1/chat/completions');
    var body = JSON.parse(options.body);
    at.equal(body.model, 'openai.gpt-oss-20b');
    at.equal(body.messages.at(-1).tool_call_id, 'a');
    at.equal(body.tools[0].function.name, 'lookup');
    var call = { index: 0, id: 'b', type: 'function', function: { name: 'lookup', arguments: '{}' } };
    var chunk = { choices: [{ index: 0, delta: { tool_calls: [call] } }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  var chunks = await collect(br.chat({ ...config, model: 'mantle/openai.gpt-oss-20b' }, history, tools, { generationFetch }));
  at.equal(chunks[0].tool_calls[0].id, 'b');
}

async function preventDuplicate(t) {
  var calls = [];
  async function send(command) {
    calls.push(command);
    if (command instanceof runtime.ConverseStreamCommand) return {};
    return { output: { message: { content: [{ text: 'ok' }] } }, stopReason: 'end_turn' };
  }
  t.mock.method(runtime.BedrockRuntimeClient.prototype, 'send', send);
  var request = { ...config, apiType: 'aws-iam' };
  await at.rejects(collect(br.chat(request, history, tools)), /returned no stream/);
  at.equal(calls.length, 1);
  var chunks = await collect(br.chat({ ...request, streaming: false }, history, tools));
  at.equal(chunks[0].content, 'ok');
  at.ok(calls[1] instanceof runtime.ConverseCommand);
  var controller = new AbortController();
  controller.abort();
  await at.rejects(collect(br.chat(request, history, tools, { signal: controller.signal })), { name: 'AbortError' });
  at.equal(calls.length, 2);
}

ts.test('Converse never resubmits an empty stream or sends a cancelled request', preventDuplicate);

async function nonStreaming(t) {
  async function send(command) {
    if (command instanceof runtime.ConverseStreamCommand) {
      var error = new Error("This model doesn't support tool use in streaming mode.");
      error.name = 'ValidationException';
      throw error;
    }
    at.ok(command instanceof runtime.ConverseCommand);
    var content = [{ toolUse: { toolUseId: 'c', name: 'lookup', input: {} } }];
    return { output: { message: { content } }, stopReason: 'tool_use' };
  }
  t.mock.method(runtime.BedrockRuntimeClient.prototype, 'send', send);
  var chunks = await collect(br.chat({ ...config, apiType: 'aws-iam' }, history, tools));
  at.equal(chunks[0].tool_calls[0].id, 'c');
}

ts.test('Bedrock restricted discovery hides unverified Mantle models and keeps profile suggestions unverified', partialDiscovery);
ts.test('Bedrock Mantle Chat Completions sends tools and streams calls', completions);
ts.test('Bedrock IAM retries explicit streaming incompatibility through Converse', nonStreaming);

async function endpoints() {
  var baseUrl = 'https://bedrock-mantle.ap-southeast-2.api.aws/v1';
  var mantle = { ...config, baseUrl };
  at.equal(br.route({ ...mantle, model: 'openai.gpt-oss-20b' }).baseUrl, baseUrl);
  at.equal(br.route(mantle).baseUrl, config.baseUrl + '/anthropic/v1');
  at.equal(br.route({ ...mantle, model: 'runtime/amazon.nova-pro-v1:0' }).apiType, 'converse');
  var runtimeUrl = config.baseUrl + '/openai/v1/';
  at.equal(br.route({ ...config, baseUrl: runtimeUrl, model: 'global.openai.gpt-6.3-astra' }).baseUrl, runtimeUrl.slice(0, -1));
  at.equal(catalog.endpoint({ baseUrl: 'ap-south-1' }).region, 'ap-south-1');
  at.throws(invalidEndpoint, /valid AWS/);
  async function credentials() {
    return { accessKeyId: 'offline', secretAccessKey: 'offline' };
  }
  var token = await catalog.bearer({ region: 'ap-southeast-2', credentials });
  at.ok(typeof token === 'string' && token.length > 50);
  function invalidEndpoint() {
    catalog.endpoint({ baseUrl: 'https://bedrock-runtime.ap-southeast-2.amazonaws.com.example.org/v1' });
  }
}

ts.test('Bedrock accepts Sydney Mantle and Runtime URLs and generates regional IAM tokens offline', endpoints);

function regionPicker() {
  var select = {};
  var custom = { style: {} };
  var options = picker.regionOptions();
  at.equal(new Set(options.match(/value="[^"]+"/g)).size, 36);
  picker.setRegion(select, custom, catalog.endpoint({ baseUrl: 'ap-southeast-2' }));
  at.equal(select.value, 'ap-southeast-2');
  at.match(options, /us-east-1 .N. Virginia/);
  select.value = 'us-east-1';
  select.onchange();
  at.equal(custom.style.display, 'none');
  at.equal(catalog.endpoint({ baseUrl: picker.selectedRegion(select, custom) }).baseUrl,
    'https://bedrock-runtime.us-east-1.amazonaws.com');
  select.value = 'custom';
  select.onchange();
  at.equal(custom.style.display, 'block');
  custom.value = 'https://bedrock-mantle.ap-south-1.api.aws/v1';
  picker.setRegion(select, custom, catalog.endpoint({ baseUrl: picker.selectedRegion(select, custom) }));
  at.equal(select.value, 'custom');
  at.equal(picker.selectedRegion(select, custom), 'https://bedrock-mantle.ap-south-1.api.aws');
  select.value = 'us-west-2';
  select.onchange();
  at.equal(picker.selectedRegion(select, custom), 'us-west-2');
}

ts.test('Bedrock region selection keeps all options and restores custom endpoints', regionPicker);
