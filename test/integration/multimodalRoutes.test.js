import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pm from '../../src/extension/providers/providerManager.js';
import * as gm from '../../src/extension/providers/providerGemini.js';
import * as ca from '../../src/UI/manager/chats/composerAttachments.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as ap from '../../src/extension/providers/attachmentPolicy.js';
import * as uploads from '../../src/extension/providers/attachmentUploads.js';

var pdf = { filename: 'notes.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjU=' };
var wav = { filename: 'audio.wav', file_data: 'data:audio/wav;base64,UklGRjEyMzRXQVZF' };
var image = 'data:image/png;base64,iVBORw0KGgo=';
var user = { role: 'user', content: 'review', images: [image, image], attachments: [pdf] };

async function collect(config, messages) {
  var chunks = [];
  for await (var chunk of pm.createProvider(config).chat(config, messages, [])) chunks.push(chunk);
  return chunks;
}

function stream(data) {
  return new Response('data: ' + JSON.stringify(data) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

async function protocols() {
  var original = globalThis.fetch;
  var requests = [];
  var answer;
  async function capture(url, init) {
    requests.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return stream(answer);
  }
  globalThis.fetch = capture;
  try {
    var config = { provider: 'gemini', model: 'models/gemini-2.5-flash', apiKey: 'test',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/old:generateContent?key=old' };
    answer = { candidates: [{ content: { parts: [{ functionCall: { name: 'read', id: 'abc', args: {} },
      thoughtSignature: 'signature' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 30, cachedContentTokenCount: 12 } };
    var chunks = await collect(config, [{ ...user, attachments: [pdf, wav] }]);
    at.equal(requests.length, 1);
    at.equal(requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
    at.equal(requests[0].headers.get('x-goog-api-key'), 'test');
    var parts = requests[0].body.contents[0].parts;
    at.equal(parts.length, 5);
    at.equal(parts[1].inlineData.mimeType, 'application/pdf');
    at.equal(parts[2].inlineData.mimeType, 'audio/wav');
    at.equal(chunks[0].usage.cached_input_tokens, 12);
    var history = [{ role: 'user', content: 'run' }, { role: 'assistant', tool_calls: chunks[0].tool_calls },
      { role: 'tool', tool_call_id: 'abc', content: 'result' }];
    await collect(config, history);
    at.equal(requests[1].body.contents[1].parts[0].thoughtSignature, 'signature');
    at.equal(requests[1].body.contents[2].parts[0].functionResponse.id, 'abc');
    at.equal(requests[1].body.contents[2].parts[0].functionResponse.name, 'read');
    answer = { promptFeedback: { blockReason: 'SAFETY' } };
    await at.rejects(collect(config, [user]), /SAFETY/);
    answer = { candidates: [] };
    await at.rejects(collect(config, [user]), /no content/);
    at.equal(requests.length, 4);
    config.apiType = 'gemini-chat';
    answer = { choices: [{ delta: { content: 'ok' } }] };
    var chat = await collect(config, history.concat([{ ...user, attachments: [wav] }]));
    at.equal(chat[0].content, 'ok');
    var request = requests[4];
    at.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    at.equal(request.headers.get('Authorization'), 'Bearer test');
    at.equal(request.body.messages[1].tool_calls[0].extra_content.google.thought_signature, 'signature');
    at.equal(request.body.messages[3].content.at(-1).type, 'input_audio');
    config.provider = 'compatible:test';
    config.baseUrl = 'https://example.invalid/custom/v1';
    await collect(config, [{ role: 'user', content: 'hi' }]);
    at.equal(requests[5].url, config.baseUrl + '/chat/completions');
    config.apiType = 'anthropic';
    config.model = 'claude-test';
    answer = { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } };
    await collect(config, [user]);
    at.equal(requests[6].url, config.baseUrl + '/messages');
    var content = requests[6].body.messages[0].content;
    at.equal(content.length, 4);
    at.ok(JSON.stringify(content).includes('application/pdf'));
    at.ok(JSON.stringify(content).includes('"type":"document"'));
  } finally {
    globalThis.fetch = original;
  }
}

async function lifecycle() {
  var original = globalThis.fetch;
  var calls = [];
  var target = 'https://fixture.invalid/upload/session';
  async function simulate(url, options) {
    calls.push([String(url), options.method]);
    if (options.method === 'DELETE') return Response.json({});
    if (options.headers['X-Goog-Upload-Command'] === 'start') return new Response('', { headers: { 'x-goog-upload-url': target } });
    if (String(url) === target) return Response.json({ file: { name: 'files/abc', uri: 'https://fixture.invalid/files/abc', state: 'ACTIVE' } });
    at.equal(options.body.get('file').name, 'notes.pdf');
    return Response.json({ id: 'file-abc' });
  }
  globalThis.fetch = simulate;
  try {
    for (var route of ['gemini', 'anthropic', 'openai', 'openai-responses']) {
      calls.length = 0;
      var config = { provider: 'compatible:fixture', apiType: route, baseUrl: 'https://fixture.invalid/v1beta' };
      var session = { attachments: [pdf] };
      var messages = [user];
      at.equal(await uploads.prepareMessages(config, messages, session), messages);
      at.equal(calls.length, 0);
      session.uploadAttachments = true;
      var wire = await uploads.prepareMessages(config, messages, session);
      at.ok(wire[0].attachments[0].uri || wire[0].attachments[0].file_id);
      at.equal(user.attachments[0], pdf);
      at.deepEqual(await uploads.prepareMessages(config, messages, session), wire);
      await uploads.release(session);
      await uploads.release(session);
      at.equal(calls.length, route === 'gemini' ? 3 : 2);
      at.equal(calls.at(-1)[1], 'DELETE');
    }
    target = 'https://unrelated.invalid/session';
    calls.length = 0;
    config.apiType = 'gemini';
    await at.rejects(uploads.prepareMessages(config, [user], session), /destination/);
    at.equal(calls.length, 1);
  } finally {
    globalThis.fetch = original;
  }
}

async function switching() {
  var config = { provider: 'gemini', apiType: 'gemini', model: 'gemini-2.5-flash' };
  ap.validate(config, [pdf, wav], [image]);
  at.equal(ap.allowChild(config, config, false), false);
  at.equal(ap.allowChild(config, config, true), true);
  at.equal(ap.allowChild(config, { ...config, baseUrl: 'elsewhere' }, true), false);
  var history = [{ ...user, provider: 'anthropic' }];
  ap.filterHistory(history, config);
  at.equal(history[0].images, undefined);
  at.equal(history[0].attachments, undefined);
  at.match(history[0].content, /omitted/);
  var chat = { input: { value: 'read' } };
  await ca.queueFiles(chat, [new File(['%PDF-1.5'], 'test.pdf')]);
  ds.state.savedProviderConfigs.gemini = { apiType: 'gemini-chat' };
  at.equal(ca.prepareAttachments(chat, config.model, config.provider), null);
  ds.state.savedProviderConfigs.gemini.apiType = 'gemini';
  at.equal(ca.prepareAttachments(chat, config.model, config.provider).attachments.length, 1);
  await at.rejects(ca.readAttachment(new File(['bogus'], 'sample.mp4')), /format/);
  var invalid = { ...pdf, file_id: 'unexpected' };
  function sendInvalid() {
    ap.validate(config, [invalid], []);
  }
  at.throws(sendInvalid, /Invalid/);
}

async function imageEndpoints() {
  var original = globalThis.fetch;
  var urls = [];
  async function imageRequest(url) {
    urls.push(String(url));
    if (String(url).endsWith('generations')) return Response.json({ data: [{ b64_json: 'AAAA' }] });
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'image/jpeg' } }] } }] });
  }
  globalThis.fetch = imageRequest;
  try {
    var cfg = { provider: 'gemini', model: 'gemini-image' };
    at.match(await gm.images(cfg, 'sample'), /^data:image\/jpeg/);
    cfg.apiType = 'gemini-chat';
    at.match(await gm.images(cfg, 'sample'), /^data:image\/png/);
    at.match(urls[0], /:generateContent$/);
    at.match(urls[1], /openai\/images\/generations$/);
  } finally {
    globalThis.fetch = original;
  }
}

ts.test('Gemini native and Chat Completions preserve tool calls and route compatible providers', protocols);
ts.test('Temporary uploads require consent, reuse IDs and clean up without changing history', lifecycle);
ts.test('Model switches preserve drafts and restrict attachment sharing', switching);
ts.test('Gemini image generation follows the selected protocol', imageEndpoints);
