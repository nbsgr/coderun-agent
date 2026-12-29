import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as bu from '../../src/extension/manager/agent/baseUsage.js';
import * as counts from '../../src/extension/providers/countBaseTokens.js';
import * as ui from '../../src/UI/manager/chats/baseUsage.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';

function fixture(provider, apiType, model) {
  var events = [];
  function get(key, fallback) {
    if (key === 'coderun_selected_provider') return provider;
    if (key === 'coderun_provider_configs') return JSON.stringify({ [provider]: {
      baseUrl: 'https://fixture.invalid/v1', apiType, model: 'old'
    } });
    return fallback;
  }
  function secret(key) {
    if (key === 'coderun.apiKey.' + provider) return 'secret-value';
    throw new Error('Unexpected credential lookup');
  }
  function postMessage(event) {
    events.push(event);
  }
  return {
    events, context: { globalState: { get }, secrets: { get: secret } }, webview: { postMessage },
    message: { conversationId: 'base', requestId: 3, provider, model, draft: 'PRIVATE_DRAFT', history: ['PRIVATE_HISTORY'] }
  };
}

async function checkProviders() {
  var original = globalThis.fetch;
  var calls = [];
  async function capture(url, options) {
    calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return Response.json(url.endsWith(':countTokens') ? { totalTokens: 2130 } : { input_tokens: 2345 });
  }
  function handler() {}
  globalThis.fetch = capture;
  var name = 'mcp__sample__get';
  tr.register({ name, description: 'Sample', parameters: { type: 'object', properties: {} }, metadata: { category: 'mcp' }, handler });
  try {
    var config = fixture('openai', 'openai-responses', 'gpt-4.1');
    await Promise.all([bu.handleBaseUsage(config), bu.handleBaseUsage(config)]);
    at.equal(calls.length, 1);
    at.equal(calls[0].url, 'https://fixture.invalid/v1/responses/input_tokens');
    at.equal(calls[0].body.model, 'gpt-4.1');
    at.equal(calls[0].headers.Authorization, 'Bearer secret-value');
    at.equal(calls[0].body.tools[0].name, name);
    at.ok(calls[0].body.instructions.length > 100);
    at.deepEqual(calls[0].body.input, []);
    at.equal(config.events[0].pending, true);
    at.equal(config.events.at(-1).estimate.total, 2345);
    at.equal(config.events.at(-1).estimate.approximate, false);
    at.doesNotMatch(JSON.stringify(config.events), /secret-value/);
    var anthropic = fixture('compatible:claude', 'anthropic', 'claude-test');
    await bu.handleBaseUsage(anthropic);
    at.ok(calls[1].url.endsWith('/messages/count_tokens'));
    at.equal(calls[1].headers['x-api-key'], 'secret-value');
    at.ok(calls[1].body.tools[0].input_schema);
    at.deepEqual(calls[1].body.messages, []);
    var gemini = fixture('gemini', 'gemini-chat', 'models/gemini-flash');
    await bu.handleBaseUsage(gemini);
    at.ok(calls[2].url.endsWith('/models/gemini-flash:countTokens'));
    at.equal(calls[2].headers['x-goog-api-key'], 'secret-value');
    at.equal(calls[2].body.generateContentRequest.tools[0].function_declarations[0].name, name);
    at.ok(calls[2].body.generateContentRequest.systemInstruction.parts[0].text.length > 100);
    at.equal(gemini.events.at(-1).estimate.total, 2130);
    at.equal(gemini.events.at(-1).estimate.approximate, true);
    at.doesNotMatch(JSON.stringify(calls), /PRIVATE_DRAFT|PRIVATE_HISTORY/);
    tr.unregister(name);
    await bu.handleBaseUsage(config);
    at.equal(calls.length, 4);
    at.equal(calls[3].body.tools, undefined);
    var native = fixture('gemini', 'gemini', 'gemini-pro');
    await bu.handleBaseUsage(native);
    at.equal(native.events.at(-1).estimate.approximate, false);
    var chat = fixture('compatible:chat', 'openai', 'chat-test');
    await bu.handleBaseUsage(chat);
    at.equal(chat.events.at(-1).estimate.approximate, true);
    at.equal(calls[5].url, 'https://fixture.invalid/v1/responses/input_tokens');
    var badge = {};
    var detail = {};
    function querySelector(selector) {
      return selector === '.cr-base-usage' ? badge : detail;
    }
    var chat = { convId: 'base', baseRequest: 3, container: { querySelector } };
    ui.displayBase(chat, config.events.at(-1));
    ui.displayBase(chat, config.events[0]);
    at.equal(badge.textContent, 'Base 2.3K');
    at.match(detail.textContent, /OpenAI Responses/);
  } finally {
    globalThis.fetch = original;
    tr.unregister(name);
  }
}

async function checkFallback() {
  var original = globalThis.fetch;
  var calls = 0;
  async function fail(url, options) {
    calls++;
    if (calls === 1) return new Response('', { status: 404 });
    if (calls === 2) return Response.json({ input_tokens: -1 });
    if (calls === 3) throw new Error('offline');
    var body = JSON.parse(options.body);
    if (!body.messages.length) return new Response('', { status: 400 });
    return Response.json({ input_tokens: body.system ? 1234 : 4 });
  }
  globalThis.fetch = fail;
  try {
    var ctx = fixture('compatible:test', 'openai', 'custom');
    await bu.handleBaseUsage(ctx);
    await bu.handleBaseUsage(ctx);
    at.equal(calls, 1);
    var estimate = ctx.events.at(-1).estimate;
    at.equal(estimate.source, undefined);
    at.ok(estimate.total > 0);
    var config = { provider: 'openai', model: 'x', apiType: 'openai', baseUrl: 'https://example.invalid/v1' };
    var prompt = [{ role: 'system', content: 'sample' }];
    at.equal(await counts.countBase(config, prompt, []), null);
    config.model = 'y';
    at.equal(await counts.countBase(config, prompt, []), null);
    config.provider = 'anthropic';
    var measured = await counts.countBase(config, prompt, []);
    at.equal(measured.total, 1230);
    at.equal(measured.approximate, true);
    ctx.message.provider = 'gemini';
    await bu.handleBaseUsage(ctx);
    at.equal(calls, 6);
  } finally {
    globalThis.fetch = original;
  }
}

ts.test('Base IPC uses provider counting endpoints, deduplicates and refreshes after tools change', checkProviders);
ts.test('Unsupported counts fall back locally and required placeholder tokens are subtracted', checkFallback);
