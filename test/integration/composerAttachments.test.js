import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ca from '../../src/UI/manager/chats/composerAttachments.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as wire from '../../src/extension/context/compaction/engine/sanitizeProviderWire.js';
import * as oa from '../../src/extension/providers/providerOpenAI.js';
import * as resp from '../../src/extension/providers/responses/convertResponsesInput.js';

async function checkAttachments() {
  var chat = { input: { value: 'Compare these' } };
  var png = new File([Buffer.from('89504e470d0a1a0a112233', 'hex')], 'first.png');
  var jpeg = new File([Buffer.from('ffd8ff112233', 'hex')], 'second.jpeg');
  var webp = new File(['RIFF1234WEBPdata'], 'third.webp');
  var pdf = new File(['%PDF-1.5\n'], 'notes.pdf');
  var code = new File(['const colour = "blue";'], 'file.js');
  var first = ca.queueFiles(chat, [png, jpeg, webp]);
  var second = ca.queueFiles(chat, [pdf, code]);
  at.equal(ca.prepareAttachments(chat, 'gpt-4o', 'openai'), null);
  await Promise.all([first, second]);
  at.equal(chat.files.length, 5);
  at.equal(ca.prepareAttachments(chat, 'model', 'ollama'), null);
  at.equal(ca.prepareAttachments(chat, 'model', 'compatible:local').attachments.length, 1);
  at.equal(ca.prepareAttachments(chat, 'gpt-3.5-turbo', 'openai'), null);
  at.equal(ca.prepareAttachments(chat, 'flux-1', 'cloudflare'), null);
  at.equal(chat.input.value, 'Compare these');
  var payload = ca.prepareAttachments(chat, 'gpt-4o', 'openai');
  at.match(payload.text, /const colour/);
  at.equal(payload.images.length, 3);
  at.match(payload.images[0], /^data:image\/png;base64,/);
  at.match(payload.images[1], /^data:image\/jpeg;base64,/);
  at.match(payload.images[2], /^data:image\/webp;base64,/);
  var messages = wire.sanitizeProviderWire([{ role: 'user', content: payload.text,
    images: payload.images, attachments: payload.attachments }], {});
  var parts = resp.convertMessagesToResponsesInput(messages).input[0].content;
  at.equal(parts.length, 5);
  at.equal(parts[0].type, 'input_text');
  at.equal(parts[3].type, 'input_image');
  at.equal(parts[4].type, 'input_file');
  at.equal(parts[4].filename, 'notes.pdf');
  var body;
  async function* create(request) {
    body = request;
    yield { choices: [{ delta: { content: 'ok' } }] };
  }
  var options = { openaiClientOverride: { chat: { completions: { create } } } };
  for await (var chunk of oa.chat({ model: 'gpt-4o', provider: 'openai' }, messages, [], options)) {
    at.equal(chunk.content, 'ok');
  }
  var content = body.messages[0].content;
  at.equal(content.length, 5);
  at.equal(content[4].type, 'file');
  at.equal(content[4].file.file_data, parts[4].file_data);
  for (var i = 1; i <= 3; i++) at.equal(content[i].image_url.url, parts[i].image_url);
  await ca.queueFiles(chat, [new File([Buffer.from([0, 1])], 'bad.exe')]);
  at.equal(chat.files.length, 5);
  chat.files.splice(3, 1);
  ca.recordInputSupport(ds.modelMetadataKey('fixture', 'example'), { input_modalities: ['text'] });
  at.equal(ca.prepareAttachments(chat, 'fixture', 'example'), null);
  at.equal(ca.prepareAttachments(chat, 'gemini-2.5-pro', 'gemini').images.length, 3);
}

ts.test('ordered multi-file drafts reach OpenAI Chat and Responses with native MIME and PDF parts', checkAttachments);
