import * as pu from '../../src/extension/providers/providerUtils.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from '../../src/extension/agents/state/tokenManager.js';
import * as ru from '../../src/UI/manager/chats/requestUsage.js';
import * as ant from '../../src/extension/providers/providerAnthropic.js';
import * as parser from '../../src/extension/providers/responses/createResponsesStreamParser.js';

async function checkLiveCache() {
  var token = tm.createTokenManager();
  function toggle(name, active) {
    if (name === 'cr-cache-with-history') hit.history = active;
  }
  var hit = { classList: { toggle } };
  function querySelector(selector) {
    if (selector === '.cr-cache-hit') return hit;
    return {};
  }
  var chat = { S: {}, container: { querySelector } };
  function show(event) {
    ru.updateRequestUsage(chat, event);
    ru.displayRequestUsage(chat, 10000, String);
    return hit.textContent;
  }
  function receive(usage) {
    return show({ type: 'usage', usage: token.updateUsage(usage).currentUsage });
  }
  async function offline() {
    var usage = { input_tokens: 200, cache_read_input_tokens: 600, cache_creation_input_tokens: 200 };
    var start = { type: 'message_start', message: { usage } };
    return new Response('data: ' + JSON.stringify(start) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  var saved = globalThis.fetch;
  try {
    globalThis.fetch = offline;
    token.beginRequest();
    at.equal(show({ type: 'context_estimate' }), 'Cache-hit: …');
    for await (var chunk of ant.chat({ model: 'fixture', baseUrl: 'https://offline.invalid' }, [], [])) {
      if (chunk.usage) at.equal(receive(chunk.usage), 'Cache-hit: 60%');
    }
    at.equal(receive({ completion_tokens: 90 }), 'Cache-hit: 60%');
    at.equal(show({ type: 'context_estimate', agentType: 'subagent' }), 'Cache-hit: 60%');
    at.equal(token.endRequest().sessionUsage.cached_input_tokens, 600);
    token.beginRequest();
    at.equal(receive({ prompt_tokens: 100, cached_input_tokens: 0 }), 'Cache-hit: 0%');
    token.endRequest();
    token.beginRequest();
    show({ type: 'context_estimate' });
    at.equal(receive({ prompt_tokens: 100 }), 'Cache-hit: 0% (last)');
    at.equal(show({ type: 'usage', usage: token.endRequest().currentUsage, requestComplete: true }), 'Last 0% · Cache-hit: NONE');
    at.match(hit.title, /did not report/);
    at.equal(hit.history, true);
    var missing = { provider: 'other', type: 'usage', usage: { prompt_tokens: 500 }, requestComplete: true };
    at.equal(show(missing), 'Cache-hit: NONE');
    at.match(hit.title, /Other/);
    at.equal(hit.history, false);
    at.equal(show({ ...missing, usage: { prompt_tokens: 100, cached_input_tokens: 84 } }), 'Cache-hit: 84%');
    at.equal(show(missing), 'Last 84% · Cache-hit: NONE');
    chat.S = { sessionUsage: JSON.parse(JSON.stringify(chat.S.sessionUsage)) };
    at.equal(show(missing), 'Last 84% · Cache-hit: NONE');
    chat.S = {};
    at.equal(show(missing), 'Cache-hit: NONE');
    var response = { output: [], usage: { input_tokens: 400, input_tokens_details: { cached_tokens: 300 } } };
    var result = parser.createResponsesStreamParser().parseEvent({ type: 'response.completed', response });
    at.equal(result.usage.cached_input_tokens, 300);
  } finally {
    globalThis.fetch = saved;
  }
}

ts.test('live provider usage distinguishes reads, writes, zero and missing reports', checkLiveCache);

function requestOrdering() {
  var token = tm.createTokenManager();
  var chat = { S: {}, usageProvider: 'fixture' };
  token.beginRequest();
  var first = token.updateUsage({ prompt_tokens: 120 });
  at.equal(first.currentUsage.cache_reported, false);
  var split = pu.extractOpenAIStyleChunk({ usage: { prompt_tokens_details: { cached_tokens: 60 } } });
  var read = token.updateUsage(split);
  at.equal(read.currentUsage.cache_reported, true);
  at.equal(token.endRequest().sessionUsage.cached_input_tokens, 60);
  token.beginRequest();
  at.equal(token.updateUsage({ cached_input_tokens: 30 }).currentUsage.cache_reported, false);
  at.equal(token.updateUsage({ prompt_tokens: 100 }).currentUsage.cache_reported, true);
  at.equal(token.endRequest().sessionUsage.cached_input_tokens, 90);
  token.beginRequest();
  token.updateUsage({ prompt_tokens: 20, cached_input_tokens: 0, cache_reported: false });
  at.equal(token.endRequest().currentUsage.cache_reported, false);

  ru.updateRequestUsage(chat, { type: 'context_estimate', requestId: 'a' });
  var report = { type: 'usage', requestId: 'a', usage: read.currentUsage, requestComplete: true };
  ru.updateRequestUsage(chat, report);
  ru.updateRequestUsage(chat, { type: 'context_estimate', requestId: 'b' });
  ru.updateRequestUsage(chat, report);
  at.equal(chat.S.latestRequest.pending, true);
  ru.updateRequestUsage(chat, { ...report, requestId: 'b', usage: { prompt_tokens: 80 } });
  ru.updateRequestUsage(chat, { ...report, requestId: 'b' });
  at.equal(chat.S.latestRequest.cached, null);
  at.equal(chat.S.sessionUsage.cacheReports[0].cached, 60);
}

ts.test('Cache-only usage chunks survive both delivery orders and old attempts cannot replace the current badge', requestOrdering);

function earlyResponses() {
  var stream = parser.createResponsesStreamParser();
  var start = { type: 'response.in_progress', response: { usage: { input_tokens: 10000, input_tokens_details: { cached_tokens: 20 } } } };
  var partial = stream.parseEvent(start);
  at.equal(partial.usage.cached_input_tokens, 20);
  var hit = {};
  function querySelector(selector) { return selector === '.cr-cache-hit' ? hit : null; }
  var chat = { S: {}, container: { querySelector } };
  ru.updateRequestUsage(chat, { type: 'usage', usage: partial.usage });
  ru.displayCache(chat);
  at.equal(hit.textContent, 'Cache-hit: 0.2%');
  var middle = stream.parseEvent({ type: 'response.output_text.delta', delta: 'hello',
    usage: { prompt_tokens: 10000, prompt_cache_hit_tokens: 7750 } });
  at.equal(middle.content, 'hello');
  at.equal(middle.usage.cached_input_tokens, 7750);
  var final = stream.parseEvent({ type: 'response.completed', response: { output: [],
    usage: { input_tokens: 10000, prompt_tokens_details: { cached_tokens: 7750 } } } });
  at.equal(final.usage.cached_input_tokens, 7750);
  at.equal(pu.extractOpenAIStyleChunk({ usage: { prompt_cache_hit_tokens: 32 } }).usage.cached_input_tokens, 32);
  at.equal(pu.extractOpenAIStyleChunk({ usage: { prompt_tokens: 100, cache_reported: false, cached_input_tokens: 0 } }).usage.cached_input_tokens, undefined);
  at.equal(stream.parseEvent({ type: 'response.created', response: { usage: { input_tokens: 0, output_tokens: 0 } } }), null);
}

ts.test('Responses streams publish partial cache reports without dropping text or rounding small hits to zero', earlyResponses);

async function lateCache() {
  var original = globalThis.fetch;
  var events = [
    { type: 'message_start', message: { usage: { input_tokens: 30, output_tokens: 0 } } },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'first', name: 'read_file', input: { file_path: 'fixture.txt' } } },
    { type: 'message_delta', usage: { cache_read_input_tokens: 60, cache_creation_input_tokens: 10, output_tokens: 7 } },
    { type: 'message_delta', usage: { output_tokens: 8 } }
  ];
  async function respond() {
    var body = '';
    for (var event of events) body += 'data: ' + JSON.stringify(event) + '\n\n';
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }
  var token = tm.createTokenManager();
  async function consume() {
    var calls = [];
    for await (var chunk of ant.chat({ model: 'fixture', baseUrl: 'https://offline.invalid' }, [], [])) {
      if (chunk.usage) token.updateUsage(chunk.usage);
      if (chunk.tool_calls) calls.push(...chunk.tool_calls);
    }
    return calls;
  }
  try {
    globalThis.fetch = respond;
    token.beginRequest();
    var calls = await consume();
    at.deepEqual(JSON.parse(calls[0].function.arguments), { file_path: 'fixture.txt' });
    var report = token.endRequest();
    at.equal(report.currentUsage.prompt_tokens, 100);
    at.equal(report.currentUsage.cached_input_tokens, 60);
    at.equal(report.sessionUsage.total_tokens, 108);
    at.equal(report.sessionUsage.cached_input_tokens, 60);
    token.beginRequest();
    var alias = token.updateUsage({ prompt_tokens: 50, prompt_cache_hit_tokens: 0 });
    at.equal(alias.currentUsage.cache_reported, true);
    at.equal(alias.currentUsage.cached_input_tokens, 0);
    events = [{ type: 'content_block_delta', index: 4, delta: { type: 'input_json_delta', partial_json: '{}' } }];
    await at.rejects(consume, /without a matching tool start/);
  } finally {
    globalThis.fetch = original;
  }
}

ts.test('Anthropic late cache reads include writes only in the denominator and preserve tool identity', lateCache);
