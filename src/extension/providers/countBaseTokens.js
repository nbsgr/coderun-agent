import * as endpoint from './providerEndpoint.js';
import * as crypto from 'node:crypto';
import * as gm from './providerGemini.js';
import * as ant from './providerAnthropic.js';
import * as ri from './responses/convertResponsesInput.js';
import * as rt from './responses/normalizeResponsesTools.js';
import * as support from '../../UI/manager/models/attachmentSupport.js';

// Only counts are retained. Key by request content, endpoint and credentials.
var counts = new Map();
var supported = new Map();

function endpointKey(config) {
  return JSON.stringify([config.provider, config.baseUrl, config.apiType, config.model]);
}

export function canCountRequest(config) {
  if (!config.provider?.startsWith('compatible')) return true;
  // Never send chat history to an unverified compatible counting route.
  return (supported.get(endpointKey(config)) || 0) > Date.now();
}

function buildRequest(config, messages, tools, full) {
  var route = support.family(config.provider, config.apiType);
  if (route === 'bedrock') return null;
  if (route === 'gateway' || !config.model || !config.baseUrl) return null;
  var base = new URL(endpoint.base(config.baseUrl));
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) return null;
  base.hash = '';
  base.search = '';
  var root = base.href.replace(/\/+$/, '');
  var headers = { 'Content-Type': 'application/json' };
  var model = config.model;
  var system = [];
  var turns = [];
  for (var message of messages) {
    if (message.role === 'system') system.push(message.content);
    else turns.push(message);
  }
  system = system.join('\n\n');
  if (route === 'gemini' || route === 'gemini-chat') {
    model = model.replace(/^models\//, '');
    var request = gm.buildNativeRequest(messages, tools);
    request.model = 'models/' + model;
    var native = gm.nativeBase({ baseUrl: root.replace(/\/chat\/completions$/, '') });
    return {
      url: native + '/models/' + encodeURIComponent(model) + ':countTokens',
      headers: gm.nativeHeadersFor(config), body: { generateContentRequest: request },
      source: 'Gemini countTokens', equivalent: route === 'gemini-chat'
    };
  }
  if (route === 'anthropic') {
    if (config.apiKey) headers['x-api-key'] = config.apiKey;
    if (config.provider.startsWith('compatible') && config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    for (var turn of turns) {
      for (var doc of turn.attachments || []) {
        if (doc.file_id) headers['anthropic-beta'] = 'files-api-2025-04-14';
      }
    }
    var anthropic = { model, system, messages: full ? ant.convertMessages(turns) : [] };
    ant.applyAnthropicTools(anthropic, tools);
    return { url: root.replace(/\/messages$/, '') + '/messages/count_tokens', headers, body: anthropic, source: 'Anthropic count_tokens' };
  }
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey;
  var body = { model, ...ri.convertMessagesToResponsesInput(messages) };
  if (!body.instructions) delete body.instructions;
  if (tools.length) body.tools = rt.normalizeResponsesTools(tools);
  return {
    url: root.replace(/\/(chat\/completions|responses)$/, '') + '/responses/input_tokens',
    headers, body, source: 'OpenAI Responses input_tokens', equivalent: route === 'openai'
  };
}

async function readCount(request, body, signal) {
  var response = await fetch(request.url, {
    method: 'POST', headers: request.headers, body: JSON.stringify(body), signal, redirect: 'error'
  });
  if (!response.ok) {
    await response.body?.cancel?.();
    return { status: response.status };
  }
  var data = await response.json();
  var tokens = request.body.generateContentRequest ? data.totalTokens : data.input_tokens;
  if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error('Invalid token count');
  return { tokens };
}

// Some APIs require a nonempty user turn. Subtract the cost of the same fixed
// placeholder alone, so neither the user's prompt nor a dummy turn is counted.
async function countWithPlaceholder(request, signal) {
  var full = { ...request.body };
  var empty = { model: full.model };
  if (full.generateContentRequest) {
    var contents = [{ role: 'user', parts: [{ text: '.' }] }];
    full.generateContentRequest = { ...full.generateContentRequest, contents };
    empty = { generateContentRequest: { model: full.generateContentRequest.model, contents } };
  } else if (full.messages) {
    full.messages = [{ role: 'user', content: '.' }];
    empty.messages = full.messages;
  } else {
    full.input = '.';
    empty.input = full.input;
  }
  var combined = await readCount(request, full, signal);
  if (!combined.tokens) return null;
  var baseline = await readCount(request, empty, signal);
  if (!(combined.tokens > baseline.tokens)) return null;
  return { total: combined.tokens - baseline.tokens, source: request.source, approximate: true };
}

async function measure(request, full, parent) {
  try {
    var timeout = AbortSignal.timeout(8000);
    var signal = parent ? AbortSignal.any([timeout, parent]) : timeout;
    var result = await readCount(request, request.body, signal);
    if (result.tokens > 0) return { total: result.tokens, source: request.source, approximate: Boolean(request.equivalent) };
    if (!full && [400, 422].includes(result.status)) return await countWithPlaceholder(request, signal);
  } catch {
    // Unsupported, timed out or invalid response. Keep the local preview usable.
  }
  return null;
}

export async function countRequest(config, messages, tools, signal, countOperation) {
  if (signal?.aborted) return null;
  try {
    var request = buildRequest(config, messages, tools, true);
    if (request) {
      if (countOperation) countOperation('count');
      return await measure(request, true, signal);
    }
  } catch {
    // Keep local budgeting available when the endpoint lacks a counter.
  }
  return null;
}

export async function countBase(config, messages, tools, preview) {
  var request = buildRequest(config, messages, tools);
  if (!request) return null;
  var key = crypto.createHash('sha256').update(JSON.stringify([config.provider, request])).digest('hex');
  var cached = counts.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  if (preview) preview();
  if (counts.size >= 64) counts.delete(counts.keys().next().value);
  var entry = { result: measure(request), expires: Date.now() + 60000 };
  counts.set(key, entry);
  var result = await entry.result;
  if (result) {
    if (supported.size >= 1024) supported.delete(supported.keys().next().value);
    supported.set(endpointKey(config), Date.now() + 1800000);
  } else supported.delete(endpointKey(config));
  if (!result) entry.expires = Date.now() + 10000;
  return result;
}
