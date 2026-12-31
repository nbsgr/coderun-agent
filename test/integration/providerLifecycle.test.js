import * as inputs from '../../src/extension/providers/inputCapabilities.js';
import * as store from '../../src/extension/providers/inputCapabilityStore.js';
import * as rp from '../../src/extension/providers/responses/createResponsesStreamParser.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as js from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as recall from '../../src/extension/tools/history/attachmentRecall.js';
import * as cp from '../../src/extension/repository/chats/compactionCheckpointStore.js';
import * as pm from '../../src/extension/providers/providerManager.js';
import * as policy from '../../src/extension/providers/attachmentPolicy.js';
import * as uploads from '../../src/extension/providers/attachmentUploads.js';
import * as stream from '../../src/extension/manager/agent/streamTurn.js';
import * as manager from '../../src/extension/agents/state/tokenManager.js';
import * as te from '../../src/extension/manager/agent/tokenEstimator.js';
import * as cx from '../../src/UI/manager/chats/chatContextState.js';

var png = 'data:image/png;base64,iVBORw0KGgo=';
var pdf = { filename: 'test.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjU=' };

function sse(item) {
  return new Response('data: ' + JSON.stringify(item) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

async function run(config, events, history, isContinuation) {
  var tokens = manager.createTokenManager();
  function record(event) {
    if (event?.type) events.push(event);
  }
  await stream.executeStreamingModelTurn({
    provider: pm.createProvider(config), config, sessionId: 'test', sessionCtx: { config, isContinuation }, iteration: 1,
    activeToolDefinitions: [], messages: history || [{ role: 'user', content: 'hello' }], effectivePrompt: 'hello',
    sendEvent: record, sendHistoryUpdate: record, tokenManager: tokens, fullThinking: '', fullContent: '',
    sessionUsage: tokens.getSessionUsage()
  });
  return tokens.getSessionUsage();
}

async function retries() {
  var original = globalThis.fetch;
  var requests = [];
  async function respond(url, options) {
    requests.push(JSON.parse(options.body));
    at.equal(String(url), 'https://fixture.invalid/v1/chat/completions');
    if (requests.length === 1) return Response.json({ error: { message: 'Unknown parameter stream_options' } }, { status: 400 });
    return sse({ choices: [{ delta: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  }
  globalThis.fetch = respond;
  try {
    for (var apiType of ['openai', 'gemini-chat']) {
      requests = [];
      var events = [];
      var usage = await run({ provider: 'compatible:chat', apiType, baseUrl: 'https://fixture.invalid/v1/chat/completions',
        model: 'fixture', contextLength: 16384 }, events);
      at.equal(requests.length, 2);
      at.ok(requests[0].stream_options);
      at.equal(requests[1].stream_options, undefined);
      at.equal(usage.requests, 2);
      at.equal(usage.retries, 1);
      at.equal(usage.total_tokens, 12);
      at.equal(usage.estimated_prompt_tokens, 0);
      var ids = new Set();
      for (var event of events) {
        if (event.requestComplete) ids.add(event.requestId);
      }
      at.equal(ids.size, 2);
    }
  } finally {
    globalThis.fetch = original;
  }
}

async function nativeUsage() {
  var original = globalThis.fetch;
  async function respond(url) {
    if (String(url).endsWith('/messages')) {
      at.equal(String(url), 'https://fixture.invalid/v1/messages');
      return new Response('data: {"type":"message_start","message":{"usage":{"output_tokens":0}}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"done"}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n\n');
    }
    at.match(String(url), /v1beta\/models\/fixture:streamGenerateContent/);
    return sse({ candidates: [{ content: { parts: [{ text: 'done' }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 4, totalTokenCount: 19 } });
  }
  globalThis.fetch = respond;
  try {
    for (var compatible of [true, false]) {
      var config = { model: 'fixture', contextLength: 8192, provider: compatible ? 'compatible:gem' : 'gemini',
        apiType: 'gemini', baseUrl: 'https://fixture.invalid/v1beta/openai/chat/completions' };
      var gem = await run(config, []);
      at.equal(gem.reasoning_tokens, 4);
      at.equal(gem.completion_tokens, 7);
      at.equal(gem.total_tokens, 19);
      var ant = await run({ ...config, provider: compatible ? 'compatible:ant' : 'anthropic',
        apiType: 'anthropic', baseUrl: 'https://fixture.invalid/v1/messages' }, []);
      at.equal(ant.completion_tokens, 3);
      at.ok(ant.estimated_prompt_tokens > 0);
    }
  } finally {
    globalThis.fetch = original;
  }
}

async function retrieval() {
  var dir = await fs.mkdtemp(path.join(os.tmpdir(), 'coderun-recall-'));
  try {
    var config = { provider: 'gemini', model: 'fixture', apiType: 'gemini-chat', inputOverrides: { multiple_images: false } };
    var messages = [{ role: 'user', seq: 1, msgId: 'a', provider: 'gemini', content: 'first',
      images: [png], imageNames: ['screen.png'], attachments: [pdf] },
    { role: 'user', seq: 2, msgId: 'b', provider: 'gemini', content: 'second', images: [png] }];
    await js.writeFullJsonlConversation(dir, { id: 'fixture', messages });
    var saved = await js.readFullJsonlConversation(dir, 'fixture');
    var wire = saved.messages.slice();
    policy.filterHistory(wire, config);
    at.equal(wire[0].images, undefined);
    at.equal(wire[0].attachments, undefined);
    at.deepEqual(wire[1].images, [png]);
    var context = { config, recalled: new Map(), getHistoryMessages: history };
    function history() {
      return saved.messages;
    }
    for await (var item of recall.listAttachments({}, context)) at.match(item.content, /screen.png/);
    for await (var result of recall.recallAttachment({ id: '1-image-1' }, context)) at.equal(result.success, true);
    var next = recall.append(wire, context, config);
    var prior = { ...wire[1], attachments: [{ file_id: 'file-1' }] };
    at.deepEqual(recall.append([prior], context, config)[0].attachments, prior.attachments);
    at.equal(next[1].images, undefined);
    at.deepEqual(next.at(-1).images, [png]);
    at.deepEqual(saved.messages, messages);
    at.deepEqual((await js.readFullJsonlConversation(dir, 'fixture')).messages, messages);
    config.inputOverrides.files_api = false;
    await at.rejects(uploads.prepareMessages(config, messages, { uploadAttachments: true, attachments: [pdf] }), /Files API/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function scopedLimits() {
  var saved = globalThis.window;
  function getModelContextWindow() {
    return 8192;
  }
  globalThis.window = { getModelContextWindow };
  try {
    var config = { provider: 'compatible:a', model: 'gpt-5', baseUrl: 'https://one.invalid/v1', contextLength: 8192 };
    var record = cp.scoped({}, config);
    at.equal(cp.matchesProfile(record, { ...config, baseUrl: 'https://two.invalid/v1' }), false);
    at.equal(cx.getModelContextLimit(config.model), 8192);
    var budget = te.resolveUnifiedCompactionBudget(config, { learnedCap: 4096 });
    at.equal(budget.modelInputLimit, 4096);
    at.ok(budget.outputReservation + budget.availableInputBudget <= 4096);
    function malformed() {
      policy.validate(config, [], ['data:image/png;base64,YWJj']);
    }
    at.throws(malformed, /Invalid image/);
  } finally {
    globalThis.window = saved;
  }
}

ts.test('Compatible Chat retry without usage options has its own request identity', retries);
ts.test('Native and compatible partial usage and Gemini reasoning remain accurate', nativeUsage);
ts.test('Reload and recall preserve source attachments with a single image budget', retrieval);
ts.test('Profile changes, learned limits and image signatures are enforced', scopedLimits);

function partialResponses() {
  var chunk = rp.createResponsesStreamParser().parseEvent({ type: 'response.completed',
    response: { usage: { input_tokens: 40, input_tokens_details: { cached_tokens: 0 } } } });
  var tokens = manager.createTokenManager();
  tokens.countOperation('count');
  tokens.countOperation('upload');
  tokens.beginRequest();
  tokens.updateUsage(chunk.usage);
  var done = tokens.endRequest(40, 7);
  at.equal(done.currentUsage.outputReported, false);
  at.equal(done.sessionUsage.estimated_completion_tokens, 7);
  at.equal(done.sessionUsage.requests, 1);
  at.equal(done.sessionUsage.count_calls, 1);
  at.equal(done.sessionUsage.upload_calls, 1);
}

ts.test('Responses partial usage preserves estimates and distinguishes count and upload calls', partialResponses);

async function switchedModel() {
  var original = globalThis.fetch;
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'input-test-'));
  var context = { globalStorageUri: { fsPath: directory } };
  var history = [{ role: 'user', content: 'Inspect earlier', images: [png] },
    { role: 'assistant', content: 'Earlier answer' }, { role: 'user', content: 'Continue task' }];
  var requests = [];
  async function respond(url, options) {
    requests.push(options.body);
    if (options.body.includes('iVBORw0KGgo')) {
      return Response.json({ error: { message: 'This model does not support image inputs' } }, { status: 400 });
    }
    if (String(url).endsWith('/messages')) {
      return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"done"}}\n\n');
    }
    if (String(url).includes('streamGenerateContent')) return sse({ candidates: [{ content: { parts: [{ text: 'done' }] } }] });
    if (String(url).endsWith('/responses')) return sse({ type: 'response.output_text.delta', delta: 'done' });
    return sse({ choices: [{ delta: { content: 'done' } }] });
  }
  globalThis.fetch = respond;
  await store.initialize(context);
  try {
    for (var apiType of ['openai', 'openai-responses', 'anthropic', 'gemini', 'gemini-chat']) {
      for (var provider of ['compatible:fixture', apiType.split('-')[0]]) {
        requests = [];
        var config = { provider, apiType, baseUrl: 'https://fixture.invalid/private-route/v1',
          model: 'fixture', contextLength: 32768, apiKey: 'fake-credential' };
        var vision = { ...config, model: 'vision' };
        inputs.observe(vision, history);
        var events = [];
        var usage = await run(config, events, history);
        at.equal(requests.length, 2, provider + ' ' + apiType);
        at.equal(usage.retries, 1);
        at.match(requests[1], /Earlier answer/);
        at.match(requests[1], /Continue task/);
        at.doesNotMatch(requests[1], /iVBORw0KGgo/);
        at.deepEqual(history[0].images, [png]);
        await store.flush();
        var data = await fs.readFile(store.address(vision).file, 'utf8');
        at.doesNotMatch(data, /private-route|fake-credential|iVBORw0KGgo|Inspect earlier/);
        await store.initialize(context);
        await store.load(config);
        await store.load(vision);
        at.equal(inputs.resolve(config).image, undefined);
        at.equal(inputs.resolve(vision).image, true);
        at.equal(inputs.resolve({ ...config, baseUrl: 'https://different.invalid' }).image, undefined);
        var models = [{ id: 'fixture', supports_image: true }];
        await inputs.registerModels(config, models);
        at.equal(models[0].learnedInputs, undefined);
        await store.edit(config, 'confirm', { image: false });
        await store.load(config);
        at.equal(inputs.resolve(config).image, false);
        await run(config, [], history);
        at.equal(requests.length, 3);
        at.doesNotMatch(requests[2], /iVBORw0KGgo/);
        await run({ ...config, model: 'resume' }, [], [history[0]], true);
        at.equal(requests.length, 5);
        at.match(requests[4], /Inspect earlier/);
        at.doesNotMatch(requests[4], /iVBORw0KGgo/);
      }
    }
  } finally {
    globalThis.fetch = original;
    await store.flush();
    await store.initialize();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

ts.test('Model switches retry historical images once and remember support across restarts per route', switchedModel);

async function safeInputFailure() {
  var original = globalThis.fetch;
  var config = { provider: 'compatible:safe', apiType: 'openai', model: 'safe', baseUrl: 'https://safe.invalid/v1' };
  var calls = 0;
  var prior = { role: 'user', content: 'Previous', images: [png] };
  var fresh = { role: 'user', content: 'New upload', images: [png] };
  async function reject() {
    calls++;
    return Response.json({ error: { message: 'Invalid content type. image_url is only supported by certain models.' } }, { status: 400 });
  }
  globalThis.fetch = reject;
  try {
    for (var message of ['Image quota exhausted', 'Unsupported image format', 'Invalid image encoding', 'Image too large']) {
      at.equal(inputs.observe(config, [prior], { status: 400, message }), null);
    }
    at.equal(inputs.resolve(config).image, undefined);
    await at.rejects(run(config, [], [prior, fresh]), /rejected images/);
    at.equal(calls, 1);
    at.deepEqual(fresh.images, [png]);
    at.equal(inputs.resolve(config).image, undefined);
    at.equal(inputs.resolve({ ...config, inputOverrides: { image: true } }).image, true);
  } finally {
    globalThis.fetch = original;
  }
}

ts.test('Fresh uploads never disappear during fallback and format errors do not disable vision', safeInputFailure);
