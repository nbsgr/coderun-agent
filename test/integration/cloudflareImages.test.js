import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as mm from '../../src/extension/media/mediaManager.js';
import * as et from '../../src/extension/execution/executionTrace.js';
import * as ca from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as ar from '../../src/extension/manager/chats/chatAgentRunner.js';
import * as cs from '../../src/extension/manager/chats/conversationsService.js';
import * as pc from '../../src/extension/providers/providerCompatible.js';
import * as po from '../../src/extension/providers/providerOpenAI.js';

var base = 'https://api.cloudflare.com/client/v4/accounts/fixture/ai';
var model = '@cf/black-forest-labs/flux-1-schnell';
var endpoint = base + '/run/' + model;
var config = { baseUrl: base + '/v1', model, apiType: 'openai' };

async function checkCloudflareTurns() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-workers-'));
  var previous = globalThis.fetch;
  var values = {
    coderun_conversations_storage_index: { mode: 'file_offloaded' },
    coderun_provider_configs: JSON.stringify({ 'compatible:workers': config })
  };
  var calls = [];
  var events = [];
  var id = 'workers-images';
  var bytes = Buffer.from([255, 216, 255, 224, 255, 217]);
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  async function getKey() { return 'test-token'; }
  async function postMessage(message) { if (message.event) events.push(message.event); }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update }, secrets: { get: getKey } };
  function asWebviewUri(uri) { return 'view:' + uri.fsPath; }
  function generated(event) { return event.type === 'media_generated'; }
  async function provider(url, options) {
    calls.push({ url: String(url), body: JSON.parse(options.body), headers: new Headers(options.headers) });
    if (String(url) === base + '/v1/chat/completions') {
      var chunk = { choices: [{ index: 0, delta: { content: 'Give the lion a red crown.' } }] };
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    if (String(url) !== endpoint) {
      return Response.json({ success: false, errors: [{ code: 7000, message: 'No route for that URI' }], result: null }, { status: 400 });
    }
    if (calls.length === 5) return Response.json({ success: false, errors: [{ code: 3036, message: 'Daily limit reached' }] }, { status: 429 });
    return Response.json({ success: true, errors: [], result: { image: bytes.toString('base64') } });
  }
  async function turn(message, chat) {
    events.length = 0;
    await ar.startChatSession({ conversationId: id, promptId: 'turn-' + calls.length, provider: 'compatible:workers',
      workspaceFolder: root, model: chat ? '@cf/meta/llama-3.1-8b-instruct' : model, contextWindow: chat ? 32768 : 0, historyMode: 'host_authoritative', history: [], message }, { postMessage, asWebviewUri }, context);
    at.equal(calls.at(-1).url, chat ? base + '/v1/chat/completions' : endpoint);
    if (!chat) at.match(events.find(generated).webviewUri, /^view:.*\.jpg$/);
    at.equal(events.at(-1).committed, true);
  }
  globalThis.fetch = provider;
  mm.setStoragePath(root);
  et.setStoragePath(root);
  try {
    var prompt = 'hi generate an image of lion';
    await turn(prompt);
    at.deepEqual(calls[0].body, { prompt });
    at.equal(calls[0].headers.get('authorization'), 'Bearer test-token');
    var edit = 'Make it golden ' + 'along the shore '.repeat(90);
    await turn(edit);
    at.equal(calls.length, 2);
    at.ok(calls[1].body.prompt.length <= 2048);
    at.match(calls[1].body.prompt, /lion/);
    at.ok(calls[1].body.prompt.endsWith(edit));
    await turn('Suggest an accessory', true);
    at.match(JSON.stringify(calls[2].body.messages), /lion/);
    await turn('Add that accessory');
    at.match(calls[3].body.prompt, /red crown/);
    at.match(calls[3].body.prompt, /lion/);
    at.equal(calls.length, 4);
    events.length = 0;
    await ar.startChatSession({ conversationId: id, promptId: 'failed', provider: 'compatible:workers',
      workspaceFolder: root, model, historyMode: 'host_authoritative', history: [], message: 'Draw a second lion' }, { postMessage, asWebviewUri }, context);
    at.match(events.at(-1).error, /Daily limit/);
    events.length = 0;
    await ar.startChatSession({ conversationId: id, isContinuation: true, provider: 'compatible:workers',
      workspaceFolder: root, model, historyMode: 'host_authoritative', history: [], message: null }, { postMessage, asWebviewUri }, context);
    at.equal(events.at(-1).committed, true);
    at.equal(calls.length, 6);
    at.equal(calls[5].body.prompt, 'Draw a second lion');
    var history = (await ca.loadSingleOffloadedConversation(context, id)).messages;
    at.equal(history.length, 11);
    at.equal(history[9].turnError, true);
    at.equal(history[10].seq, 11);
    at.notEqual(history[1].media.filePath, history[3].media.filePath);
    for (var item of [history[1], history[3], history[7], history[10]]) {
      at.equal(pa.extname(item.media.filePath), '.jpg');
      at.deepEqual(await fs.readFile(item.media.filePath), bytes);
    }
  } finally {
    globalThis.fetch = previous;
    await cs.deleteConversationOnHost(context, id);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('Cloudflare Workers AI saves consecutive Schnell images from the compatible chat profile', checkCloudflareTurns);

async function checkWorkersErrors() {
  var previous = globalThis.fetch;
  var count = 0;
  var status = 403;
  var profile = { ...config, apiKey: 'test-token', baseUrl: base + '/v1/' };
  async function respond(url, options) {
    count++;
    at.equal(url, endpoint);
    at.equal(options.method, 'POST');
    if (status === 200) return Response.json({ success: true, result: { image: 'broken' } });
    if (status === 429) return Response.json({ success: false, errors: [{ code: 3036, message: 'Daily limit reached' }] }, { status });
    return Response.json({ errors: [{ code: 10000, message: 'Authentication error' }] }, { status });
  }
  globalThis.fetch = respond;
  try {
    await at.rejects(pc.images(profile, 'a'.repeat(2049)), /2048/);
    at.equal(count, 0);
    await at.rejects(po.images(profile, 'lion'), { status: 403, isAuthError: true, message: /10000.*Authentication error/ });
    status = 429;
    await at.rejects(pc.images(profile, 'lion'), { status: 429, isAuthError: false, message: /3036.*Daily limit/ });
    status = 200;
    await at.rejects(pc.images(profile, 'lion'), /invalid or unsupported/);
    at.equal(count, 3);
  } finally {
    globalThis.fetch = previous;
  }
}

ts.test('Workers AI validation, auth, quota and malformed results never retry generation', checkWorkersErrors);

async function checkWorkersFormats() {
  var previous = globalThis.fetch;
  var controller = new AbortController();
  var calls = 0;
  async function respond(url, options) {
    calls++;
    if (calls === 1) {
      at.ok(options.body instanceof FormData);
      at.equal(options.body.get('prompt'), 'lion');
      return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } });
    }
    if (calls === 2) {
      controller.abort();
      options.signal.throwIfAborted();
    }
    at.equal(String(url), 'https://proxy.example/v1/images/generations');
    return Response.json({ data: [{ b64_json: 'ZmFrZQ==' }] });
  }
  globalThis.fetch = respond;
  try {
    var profile = { ...config, apiKey: 'test-token' };
    var binary = await pc.images({ ...profile, model: '@cf/black-forest-labs/flux-2-klein-4b' }, 'lion');
    at.match(binary, /^data:image\/png;base64,/);
    await at.rejects(pc.images(profile, 'lion', { signal: controller.signal }), { name: 'AbortError' });
    await pc.images({ ...profile, baseUrl: 'https://proxy.example/v1' }, 'lion');
    at.equal(calls, 3);
  } finally {
    globalThis.fetch = previous;
  }
}

ts.test('Workers AI accepts binary results, honors cancellation and leaves proxies unchanged', checkWorkersFormats);
