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

async function checkMediaTurns() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'coderun-media-'));
  var previous = globalThis.fetch;
  var values = { coderun_conversations_storage_index: { mode: 'file_offloaded' } };
  var images = [];
  var chats = [];
  var events = [];
  var model = 'agnes-image-2.5-flash';
  var id = 'media-switch';
  var sequence = 0;
  function get(key, fallback) { return values[key] ?? fallback; }
  async function update(key, value) { values[key] = value; }
  async function keyValue() { return 'fixture'; }
  var context = { globalStorageUri: { fsPath: root }, globalState: { get, update }, secrets: { get: keyValue } };
  async function postMessage(message) {
    if (message.event) events.push(message.event);
  }
  async function provider(url, options) {
    var body = JSON.parse(options.body);
    if (body.model === 'opaque-model' && !body.prompt) {
      return Response.json({ error: { message: 'This is an image model. Use /v1/images/generations.' } }, { status: 400 });
    }
    if (String(url).includes('/images/generations')) {
      images.push(body.prompt);
      if (sequence === 7) ar.stopChatSession({ sessionId: id });
      return Response.json({ data: [{ b64_json: Buffer.from('fixture-' + sequence).toString('base64') }] });
    }
    chats.push(body.messages);
    var chunk = { choices: [{ index: 0, delta: { content: 'Try a silver collar.' } }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  async function turn(selected, message) {
    sequence++;
    events.length = 0;
    await ar.startChatSession({ conversationId: id, promptId: 'turn-' + sequence, provider: selected === 'fixture' ? 'ollama' : 'compatible',
      workspaceFolder: root, model: selected, contextWindow: 32768,
      historyMode: sequence === 5 ? 'inline' : 'host_authoritative', history: [], message }, { postMessage }, context);
    at.ok(events.some(isDone), events.at(-1)?.error || events.at(-1)?.type);
    if (sequence === 7) {
      at.equal(events.at(-1).stopped, true);
      for (var event of events) at.notEqual(event.type, 'media_generated');
      return;
    }
    at.equal(events.at(-1).committed, true);
    return (await ca.loadSingleOffloadedConversation(context, id)).messages;
  }
  function isDone(event) { return event.type === 'agent_done'; }
  globalThis.fetch = provider;
  mm.setStoragePath(root);
  et.setStoragePath(root);
  try {
    await turn(model, 'Draw a copper fox');
    var pair = await turn(model, 'Make it blue');
    at.equal(pair.length, 4);
    at.equal(await fs.readFile(pair[1].media.filePath, 'utf8'), 'fixture-1');
    at.equal(await fs.readFile(pair[3].media.filePath, 'utf8'), 'fixture-2');
    await turn('fixture', 'Suggest an accessory');
    var wire = JSON.stringify(chats[0]);
    at.match(wire, /copper fox/);
    at.match(wire, /Make it blue/);
    var history = await turn(model, 'Add that accessory');
    at.equal(history.length, 8);
    at.equal(images.length, 3);
    at.match(images[1], /copper fox/);
    at.match(images[2], /silver collar/);
    at.match(images[2], /Make it blue/);
    at.ok(images[2].endsWith('Add that accessory'));
    at.ok(!images[2].includes(root));
    at.equal(history[6].content, 'Add that accessory');
    at.equal(await fs.readFile(history[7].media.filePath, 'utf8'), 'fixture-4');
    var fresh = await turn(model, 'Draw a lighthouse');
    at.equal(images[3], 'Draw a lighthouse');
    at.equal(fresh.length, 10);
    await turn(model, 'Make it taller');
    at.match(images[4], /lighthouse/);
    at.doesNotMatch(images[4], /collar|fox/);
    await turn(model, 'Draw a canceled scene');
    var retry = await turn(model, 'Draw a beach');
    at.equal(await fs.readFile(retry.at(-1).media.filePath, 'utf8'), 'fixture-8');
    var recovered = await turn('opaque-model', 'Make it sunny');
    at.equal(await fs.readFile(recovered.at(-1).media.filePath, 'utf8'), 'fixture-9');
    at.match(images.at(-1), /Draw a beach/);
  } finally {
    globalThis.fetch = previous;
    await cs.deleteConversationOnHost(context, id);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('same chat supports consecutive Agnes images and round trips through chat', checkMediaTurns);

async function checkSingleSubmission() {
  var previous = globalThis.fetch;
  var calls = 0;
  async function rejectRequest() {
    calls++;
    return Response.json({ error: { message: 'Invalid image request' } }, { status: 400 });
  }
  globalThis.fetch = rejectRequest;
  try {
    for (var provider of [pc, po]) {
      calls = 0;
      await at.rejects(provider.images({ model: 'agnes-image-2.5-flash', apiKey: 'fixture' }, 'test'), /Invalid image request/);
      at.equal(calls, 1);
    }
  } finally {
    globalThis.fetch = previous;
  }
}

ts.test('image request errors do not replay the generation POST', checkSingleSubmission);


