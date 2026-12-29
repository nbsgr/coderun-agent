import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as caps from '../../src/extension/providers/inputCapabilities.js';
import * as policy from '../../src/extension/providers/attachmentPolicy.js';
import * as pm from '../../src/extension/providers/providerManager.js';
import * as st from '../../src/extension/manager/agent/streamTurn.js';
import * as tm from '../../src/extension/agents/state/tokenManager.js';
import * as ca from '../../src/UI/manager/chats/composerAttachments.js';
import * as cp from '../../src/UI/manager/diffs/checkpointRenderer.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';

var pdf = { filename: 'input.pdf', file_data: 'data:application/pdf;base64,JVBERi0xLjU=' };
var prompt = { role: 'user', content: 'read', attachments: [pdf] };

async function providerRejections() {
  var original = globalThis.fetch;
  var calls = 0;
  async function rejectFile() {
    calls++;
    return Response.json({ error: { message: 'Document input is not supported', type: 'invalid_request_error' } }, { status: 400 });
  }
  function rejected(error) {
    at.match(error.message, /rejected PDF documents/);
    return error.attachmentRejected === true;
  }
  var events = [];
  function record(event) {
    events.push(event);
  }
  globalThis.fetch = rejectFile;
  try {
    for (var apiType of ['anthropic', 'gemini', 'openai', 'openai-responses']) {
      calls = 0;
      events = [];
      var config = { provider: 'compatible:fixture', apiType, model: 'fixture', contextLength: 32768,
        baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture' };
      var manager = tm.createTokenManager();
      await at.rejects(st.executeStreamingModelTurn({
        config, provider: pm.createProvider(config), messages: [prompt], activeToolDefinitions: [], iteration: 2,
        sessionId: 'fixture-' + apiType, sessionCtx: { config }, sendEvent: record, sendHistoryUpdate: record,
        tokenManager: manager, fullThinking: '', fullContent: '', sessionUsage: manager.getSessionUsage()
      }), rejected);
      at.equal(calls, 1);
      at.equal(caps.resolve(config).pdf, false);
      at.equal(caps.resolve({ ...config, model: 'other' }).pdf, undefined);
      at.equal(caps.resolve({ ...config, baseUrl: 'https://other.invalid' }).pdf, undefined);
      var projected = [prompt];
      policy.filterHistory(projected, config);
      at.equal(projected[0].attachments, undefined);
      at.equal(prompt.attachments[0], pdf);
      at.equal(manager.getSessionUsage().requests, 1);
      at.ok(events.some(isRejection));
    }
  } finally {
    globalThis.fetch = original;
  }
}

function isRejection(event) {
  return event?.type === 'inputSupport' && event.info.pdf === false;
}

function classification() {
  var config = { provider: 'openai', model: 'fixture', apiType: 'openai-responses' };
  for (var message of ['quota exceeded', 'invalid file encoding', 'timeout', 'context length exceeded', 'unsupported tools']) {
    at.equal(caps.observe(config, [prompt], new Error(message)), null);
  }
  at.equal(caps.observe(config, [prompt], { status: 503, message: 'unsupported PDF' }), null);
  var doc = { file_data: 'data:application/msword;base64,AAAA' };
  var office = { ...prompt, attachments: [doc] };
  at.equal(caps.observe(config, [office], new Error('Unsupported Word document')).failed, 'office');
  at.equal(caps.resolve(config).pdf, undefined);
  at.equal(caps.observe(config, [office], new Error('This endpoint only accepts PDF')).failed, 'office');
  var mixed = { ...prompt, attachments: [doc, pdf] };
  at.equal(caps.observe(config, [mixed], new Error('File type not supported')).info, null);
  at.equal(caps.resolve(config).pdf, undefined);
}

function draft() {
  var chat = { input: { value: 'original' }, files: [{ kind: 'pdf', name: 'test.pdf', mime: 'application/pdf', data: pdf.file_data }] };
  ca.clearAttachments(chat);
  chat.input.value = '';
  ca.restoreRejectedFiles(chat, true);
  at.equal(chat.input.value, 'original');
  at.equal(chat.files[0].data, pdf.file_data);
  var key = ds.modelMetadataKey('example', 'gemini');
  ca.recordInputSupport(key, { inputSupport: { pdf: true } });
  ca.recordInputSupport(key, { info: { pdf: false }, expires: Date.now() + 10000 });
  ca.recordInputSupport(key, { inputSupport: { pdf: true } });
  at.equal(ca.prepareAttachments(chat, 'example', 'gemini'), null);
  ca.recordInputSupport(key, { info: { pdf: false }, expires: Date.now() - 1 });
  at.equal(ca.prepareAttachments(chat, 'example', 'gemini').attachments.length, 1);
  var until = Date.now() + 20000;
  ca.recordInputSupport(key, { info: { pdf: false }, learnedInputs: { pdf: { supported: false, until } } });
  ca.recordInputSupport(key, { inputSupport: { pdf: true }, learnedInputs: { pdf: { supported: true, until: until - 1000 } } });
  at.equal(ca.prepareAttachments(chat, 'example', 'gemini'), null);
  chat.files = [{ kind: 'image', name: 'sample.jpg', converted: 'Analysis only', data: 'private bytes' }];
  var payload = ca.prepareAttachments(chat, 'example', 'gemini');
  at.deepEqual(payload.images, []);
  at.match(payload.text, /Analysis only/);
  at.doesNotMatch(payload.text, /private bytes/);
}

function report() {
  at.equal(cp.contextReport({ frontiers: {}, metrics: { beforeTokens: 20, afterTokens: 20 } }), null);
  var summary = cp.contextReport({ frontiers: { toolSeq: 42 }, metrics: { beforeTokens: 800, afterTokens: 300,
    snapshot: { messages: 3, users: 1, replies: 1, results: 1, instructions: true, tools: 5 } } });
  at.match(summary.estimate, /800 → 300/);
  at.match(summary.sections[0].text, /5 tools/);
  at.match(summary.sections[1].text, /1 user message/);
  at.match(summary.sections[2].text, /Tool output/);
  at.doesNotMatch(JSON.stringify(summary), /seq|#0|wire projection/);
}

ts.test('Rejected files stop once across all protocols and preserve source history', providerRejections);
ts.test('Office, mixed attachments and unrelated failures remain distinct', classification);
ts.test('Restored drafts preserve bytes and delegated analysis sends only text', draft);
ts.test('Context card reports actual fields and hides unchanged checkpoints', report);
