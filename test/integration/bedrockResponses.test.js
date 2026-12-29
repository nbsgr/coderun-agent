import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as sdk from '@aws-sdk/client-bedrock';
import * as br from '../../src/extension/providers/providerBedrock.js';
import * as access from '../../src/extension/providers/bedrockAvailability.js';
import * as anthropic from '../../src/extension/providers/providerAnthropic.js';
import * as ri from '../../src/extension/providers/responses/convertResponsesInput.js';
import * as st from '../../src/extension/manager/agent/streamTurn.js';
import * as tm from '../../src/extension/agents/state/tokenManager.js';
import * as nc from '../../src/extension/tools/shared/normalizeConversationToolCallId.js';

var ergo = 'global.amazon.ergo-1.0';
var kimi = 'global.moonshotai.kimi-k3.1';
var config = { provider: 'bedrock', baseUrl: 'https://bedrock-mantle.ap-southeast-2.api.aws/v1',
  apiKey: 'offline', reasoningEffort: 'medium', contextLength: 32768 };
var tools = [{ type: 'function', function: { name: 'get_time', parameters: { type: 'object', properties: {} } } }];
var call = { type: 'function_call', name: 'get_time', call_id: 'call_' + 'a'.repeat(48), id: 'fc_1', arguments: '{}' };
var follow = { ...call, call_id: 'call_2', id: 'fc_2' };

function sse(events) {
  var data = '';
  for (var event of events) data += 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n';
  return new Response(data, { headers: { 'Content-Type': 'text/event-stream' } });
}

function complete(output) {
  return { type: 'response.completed', response: { status: 'completed', output,
    usage: { input_tokens: 80, output_tokens: 20, input_tokens_details: { cached_tokens: 12 } } } };
}

function toolEvents(model) {
  var item = { type: 'reasoning', id: 'rs_1', summary: [], content: [] };
  if (model === ergo) item.encrypted_content = 'rsn_opaque_fixture';
  var events = [{ type: 'response.output_item.added', output_index: 0, item }];
  var done = { type: 'reasoning', id: 'rs_1', summary: [] };
  if (model === kimi) {
    events.push({ type: 'response.reasoning.delta', output_index: 0, content_index: 0, delta: 'Part ' },
      { type: 'response.reasoning.delta', output_index: 0, content_index: 0, delta: 'two' },
      { type: 'response.reasoning.done', output_index: 0, content_index: 0, text: 'Part two' });
    done.content = [{ type: 'reasoning_text', text: 'Part two' }];
  }
  events.push({ type: 'response.output_item.done', output_index: 0, item: done },
    { type: 'response.output_item.added', output_index: 1, item: { ...call, arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 1, item_id: call.id, delta: '{}' },
    { type: 'response.function_call_arguments.done', output_index: 1, item_id: call.id, arguments: '{}' },
    { type: 'response.output_item.done', output_index: 1, item: call },
    complete([done, call, follow]));
  return events;
}

async function continuation(t) {
  access.initialize();
  var requests = [];
  var events = [];
  var journal = [];
  function record(kind, data) {
    if (kind === 'chunk') journal.push(data.chunk);
  }
  async function flush() {}
  function sendEvent(event) {
    events.push(event);
  }
  async function fetch(url, options) {
    at.equal(String(url), 'https://bedrock-runtime.ap-southeast-2.amazonaws.com/openai/v1/responses');
    var body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 1) return sse(toolEvents(body.model));
    return sse([complete([{ type: 'message', content: [{ type: 'output_text', text: 'Finished' }] }])]);
  }
  t.mock.method(globalThis, 'fetch', fetch);
  for (var model of [ergo, kimi]) {
    requests = [];
    events = [];
    journal = [];
    var cfg = { ...config, model };
    var manager = tm.createTokenManager();
    var ctx = { config: cfg, provider: br, messages: [{ role: 'user', content: 'What time is it?' }],
      activeToolDefinitions: tools, iteration: 2, sessionId: 'offline-' + model, sessionCtx: { config: cfg, journal: { record, flush } },
      tokenManager: manager, sendEvent, sendHistoryUpdate: sendEvent, fullContent: '', fullThinking: '', sessionUsage: manager.getSessionUsage() };
    var result = await st.executeStreamingModelTurn(ctx);
    at.equal(requests[0].model, model);
    at.deepEqual(requests[0].reasoning, { effort: 'medium' });
    at.equal(requests[0].tools[0].name, 'get_time');
    at.equal(result.iterationThinking, model === kimi ? 'Part two' : '');
    at.equal(result.completedToolCalls.length, 2);
    at.equal(result.completedToolCalls[0].originalArguments, '{}');
    at.equal(result.completedToolCalls[1].id, follow.call_id);
    at.ok(!JSON.stringify(events).includes('rsn_opaque_fixture'));
    var signatures = ctx.sessionCtx.signatures;
    at.equal(journal.at(-1).signature, signatures.bedrockResponses);
    var calls = result.completedToolCalls;
    calls[0].id = nc.normalizeConversationToolCallId(calls[0].id, 2, {});
    var assistant = { role: 'assistant', tool_calls: calls, thinking: result.iterationThinking, signatures };
    ctx.messages.push(assistant);
    for (var tool of calls) ctx.messages.push({ role: 'tool', tool_call_id: tool.id, content: '12:00' });
    ctx.messages = JSON.parse(JSON.stringify(ctx.messages));
    ctx.iteration++;
    var final = await st.executeStreamingModelTurn(ctx);
    at.equal(final.iterationContent, 'Finished');
    at.equal(requests.length, 2);
    var input = requests[1].input;
    at.equal(input.length, 6);
    at.equal(input[1].type, 'reasoning');
    if (model === ergo) at.equal(input[1].encrypted_content, 'rsn_opaque_fixture');
    else at.equal(input[1].content[0].text, 'Part two');
    at.equal(input[2].type, 'function_call');
    at.equal(input[4].type, 'function_call_output');
    at.equal(input[2].call_id, input[4].call_id);
    at.equal(input[3].call_id, input[5].call_id);
    at.equal(input[4].output, '12:00');
    at.equal(ctx.sessionCtx.signatures, null);
    var other = br.route({ ...config, model: model === ergo ? kimi : ergo });
    at.equal(ri.convertMessagesToResponsesInput(ctx.messages, other).input.length, 5);
    at.equal(ri.convertMessagesToResponsesInput(ctx.messages).input.length, 5);
    at.ok(!JSON.stringify(anthropic.convertMessages([assistant])).includes('bedrockResponses'));
  }
}

async function incomplete(t) {
  var stored = [];
  async function update(key, value) {
    stored = value;
  }
  access.initialize({ globalState: { update } });
  async function generationFetch() {
    return sse(toolEvents(kimi).slice(0, -1));
  }
  async function consume() {
    for await (var chunk of br.chat({ ...config, model: kimi }, [], tools, { generationFetch })) at.ok(!chunk.signature);
  }
  await at.rejects(consume(), /before response.completed/);
  at.deepEqual(stored, []);
  for (var model of [ergo, kimi]) {
    var target = br.route({ ...config, model, apiType: 'aws-iam', apiKey: '' });
    at.equal(target.apiType, 'openai-responses');
    at.ok(target.bedrockResponses);
  }
}

async function verified(t) {
  var saved;
  function get() {
    return saved;
  }
  async function update(key, data) {
    saved = structuredClone(data);
  }
  var context = { globalState: { get, update } };
  access.initialize(context);
  async function metadata(command) {
    if (command instanceof sdk.ListInferenceProfilesCommand) return { inferenceProfileSummaries: [] };
    if (command instanceof sdk.ListFoundationModelsCommand) return { modelSummaries: [] };
    if (command instanceof sdk.GetInferenceProfileCommand) {
      return { status: 'ACTIVE', inferenceProfileId: command.input.inferenceProfileIdentifier };
    }
    at.ok(command instanceof sdk.GetFoundationModelAvailabilityCommand);
    return { authorizationStatus: 'NOT_AUTHORIZED' };
  }
  async function mantle(url) {
    at.equal(url, config.baseUrl + '/models');
    return Response.json({ data: [] });
  }
  async function generationFetch() {
    return sse([complete([{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }])]);
  }
  t.mock.method(sdk.BedrockClient.prototype, 'send', metadata);
  t.mock.method(globalThis, 'fetch', mantle);
  var report = {};
  at.deepEqual(await br.listModels(config, report), []);
  at.equal(report.hidden.length, 2);
  for (var item of report.hidden) at.equal(item.status, 'unverified');
  for (var model of [ergo, kimi]) {
    for await (var chunk of br.chat({ ...config, model }, [], [], { generationFetch })) at.equal(chunk.content, 'Done');
  }
  access.initialize(context);
  at.deepEqual(await br.listModels(config, { force: true }), [{ id: ergo }, { id: kimi }]);
  at.deepEqual(await br.listModels({ ...config, apiKey: 'another-key' }), []);
}

ts.test('Sydney Responses turns preserve scoped reasoning, journal and parallel tool output pairs', continuation);
ts.test('Bedrock refuses truncated tool streams and routes both IAM profiles to Responses', incomplete);
ts.test('Sydney profile successes survive missing listings, refresh and restart without crossing credentials', verified);
