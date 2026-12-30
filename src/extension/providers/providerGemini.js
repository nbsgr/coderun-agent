import * as compat from './providerCompatible.js';
import * as crypto from 'node:crypto';
import { handleApiResponseError, safeReadJson, safeJsonParse } from '../agents/config/utils.js';
import { getProviderTimeout, getProviderStreamIdleTimeout } from './modelClassifier.js';
import { getConfiguredOutputTokenLimit, createCompositeTimeoutSignal, iterSseJsonEvents, extractOpenAIStyleChunk } from './providerUtils.js';

export function nativeBase(config) {
  var url = new URL(config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta');
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/openai$/i, '')
    .replace(/\/models\/[^/]+:(streamGenerateContent|generateContent)$/i, '');
  return url.href.replace(/\/+$/, '');
}

function chatConfig(config) {
  var url = new URL(config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/models\/[^/]+:(streamGenerateContent|generateContent)$/i, '');
  if (url.hostname === 'generativelanguage.googleapis.com' && !url.pathname.endsWith('/openai')) {
    url.pathname += '/openai';
  }
  return Object.assign({}, config, { baseUrl: url.href, model: String(config.model || '').replace(/^models\//, '') });
}

export function nativeHeadersFor(config) {
  var headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    headers['x-goog-api-key'] = config.apiKey;
    if (config.provider?.startsWith('compatible')) headers.Authorization = 'Bearer ' + config.apiKey;
  }
  return headers;
}

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  if (Array.isArray(schema)) {
    var cleanArr = [];
    for (var ai = 0; ai < schema.length; ai++) {
      cleanArr.push(sanitizeGeminiSchema(schema[ai]));
    }
    return cleanArr;
  }

  var cleaned = {};
  for (var key in schema) {
    if (!Object.hasOwn(schema, key)) continue;

    // Discard fields known to cause Gemini Protobuf rejection
    if (key === 'additionalProperties' || key === '$schema' || key === 'title' || key === '$defs' || key === 'definitions') {
      continue;
    }

    if (key === 'properties' && schema.properties && typeof schema.properties === 'object') {
      var cleanProps = {};
      for (var propKey in schema.properties) {
        if (Object.hasOwn(schema.properties, propKey)) {
          cleanProps[propKey] = sanitizeGeminiSchema(schema.properties[propKey]);
        }
      }
      cleaned.properties = cleanProps;
    } else if (key === 'items') {
      cleaned.items = sanitizeGeminiSchema(schema.items);
    } else if (key === 'anyOf' || key === 'any_of') {
      cleaned[key] = sanitizeGeminiSchema(schema[key]);
    } else if (key === 'oneOf' || key === 'one_of') {
      cleaned[key] = sanitizeGeminiSchema(schema[key]);
    } else if (key === 'allOf' || key === 'all_of') {
      cleaned[key] = sanitizeGeminiSchema(schema[key]);
    } else {
      cleaned[key] = schema[key];
    }
  }

  return cleaned;
}

function sanitizeGeminiTools(tools) {
  if (!tools || !tools.length) return [];
  var cleaned = [];
  for (var i = 0; i < tools.length; i++) {
    var t = tools[i];
    if (t && t.function) {
      cleaned.push({
        type: t.type || 'function',
        function: {
          name: t.function.name,
          description: t.function.description || '',
          parameters: sanitizeGeminiSchema(t.function.parameters)
        }
      });
    } else {
      cleaned.push(t);
    }
  }
  return cleaned;
}

export function buildNativeRequest(messages, tools) {
  var cleanTools = (tools && tools.length) ? sanitizeGeminiTools(tools) : [];

  var nativePayload = buildNativePayload(messages);
  var nativeBody = { contents: nativePayload.contents };
  if (nativePayload.systemInstruction) {
    nativeBody.systemInstruction = nativePayload.systemInstruction;
  }
  if (cleanTools.length) {
    var functionDeclarations = [];
    for (var ti = 0; ti < cleanTools.length; ti++) {
      var t = cleanTools[ti];
      if (t && t.function) {
        functionDeclarations.push({
          name: t.function.name,
          description: t.function.description || '',
          parameters: t.function.parameters
        });
      }
    }
    nativeBody.tools = [{ function_declarations: functionDeclarations }];
  }

  return nativeBody;
}

export async function* chat(config, messages, tools, reqOpts) {
  if (config.apiType === 'gemini-chat') {
    yield* compat.streamCompatibleCompletions(chatConfig(config), messages, tools, reqOpts);
    return;
  }
  var timeoutMs = getProviderTimeout(config);
  var idleTimeoutMs = getProviderStreamIdleTimeout(config);
  var cleanModel = String(config.model || 'gemini-1.5-flash').trim().replace(/^models\//, '');
  var url = nativeBase(config) + '/models/' + encodeURIComponent(cleanModel) + ':streamGenerateContent?alt=sse';
  var nativeBody = buildNativeRequest(messages, tools);
  var geminiHeaders = nativeHeadersFor(config);
  var outputLimit = getConfiguredOutputTokenLimit(config);
  if (outputLimit.limit) nativeBody.generationConfig = { maxOutputTokens: outputLimit.limit };
  var nativeComposite = createCompositeTimeoutSignal(reqOpts && reqOpts.signal, timeoutMs);
  var response;
  try {
    response = await (reqOpts?.generationFetch || fetch)(url, {
      method: 'POST',
      headers: geminiHeaders,
      body: JSON.stringify(nativeBody),
      signal: nativeComposite.signal
    });
  } finally {
    nativeComposite.cleanup();
  }

  if (!response.ok) {
    throw await handleApiResponseError(response, 'Gemini');
  }

  if (!response.body) {
    throw new Error('Gemini API Error: Response body is empty. The server may have returned an incomplete response.');
  }

  var nativeParseState = { callCounter: 0, prefix: crypto.randomUUID().slice(0, 12) };
  var received = false;
  for await (var sseEvt of iterSseJsonEvents(response, 'GEMINI', idleTimeoutMs, reqOpts && reqOpts.signal)) {
    for (var item of Array.isArray(sseEvt.data) ? sseEvt.data : [sseEvt.data]) {
      var parsedChunk = item?.choices ? extractOpenAIStyleChunk(item) : parseChunkNative(item, nativeParseState);
      if (parsedChunk.content || parsedChunk.thinking || parsedChunk.tool_calls) received = true;
      if (received || parsedChunk.usage) yield parsedChunk;
    }
  }
  if (!received) throw new Error('Gemini returned no content or tool calls.');
}

export async function listModels(config) {
  if (config.apiType === 'gemini-chat') return compat.listModels(chatConfig(config));
  var models = [];
  var tokens = new Set();
  var token = '';
  do {
    if (tokens.has(token)) throw new Error('Gemini repeated its model page token.');
    tokens.add(token);
    var url = new URL(nativeBase(config) + '/models');
    if (token) url.searchParams.set('pageToken', token);
    var response = await fetch(url, { headers: nativeHeadersFor(config), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw await handleApiResponseError(response, 'Gemini');
    var data = await safeReadJson(response, 'Gemini');
    for (var model of Array.isArray(data) ? data : data.models || data.data || []) {
      var name = String(typeof model === 'string' ? model : model?.name || model?.id || '').replace(/^models\//, '');
      if (name) models.push({ id: name, context_window: model.inputTokenLimit || model.context_window || model.context_length || 0, raw: model });
    }
    token = data.nextPageToken || '';
  } while (token);
  return models;
}

export async function embeddings(config, texts) {
  if (config.apiType === 'gemini-chat') return compat.embeddings(chatConfig(config), texts);
  var model = String(config.model || 'embedding-001').replace(/^models\//, '');
  var url = nativeBase(config) + '/models/' + encodeURIComponent(model) + ':batchEmbedContents';
  var requests = [];
  for (var k = 0; k < texts.length; k++) {
    requests.push({ model: 'models/' + model, content: { parts: [{ text: texts[k] }] } });
  }

  var nativeHeaders = nativeHeadersFor(config);

  var resNative = await fetch(url, {
    method: 'POST',
    headers: nativeHeaders,
    body: JSON.stringify({ requests: requests }),
    signal: AbortSignal.timeout(15000)
  });
  if (!resNative.ok) throw await handleApiResponseError(resNative, 'Gemini');
  var dataNative = await safeReadJson(resNative, 'Gemini');
  var embeddingsList = [];
  if (dataNative.embeddings) {
    for (var m = 0; m < dataNative.embeddings.length; m++) {
      embeddingsList.push(dataNative.embeddings[m].values);
    }
  }
  return embeddingsList;
}

export async function images(config, prompt, options) {
  var chatMode = config.apiType === 'gemini-chat';
  var model = String(config.model || '').replace(/^models\//, '');
  var imagen = /^imagen-/.test(model);
  var url = nativeBase(config) + '/models/' + encodeURIComponent(model) + (imagen ? ':predict' : ':generateContent');
  var headers = nativeHeadersFor(config);
  var body = imagen ? { instances: [{ prompt }], parameters: { sampleCount: 1 } } :
    { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } };
  if (chatMode) {
    url = chatConfig(config).baseUrl.replace(/\/+$/, '') + '/images/generations';
    headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey };
    body = { model, prompt, response_format: 'b64_json', n: 1 };
  }
  var timeout = AbortSignal.timeout(getProviderTimeout(config));
  var signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  var response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!response.ok) throw await handleApiResponseError(response, 'Gemini');
  var data = await safeReadJson(response, 'Gemini');
  var image = data.predictions?.[0];
  if (image?.bytesBase64Encoded) return 'data:' + (image.mimeType || 'image/png') + ';base64,' + image.bytesBase64Encoded;
  if (data.data?.[0]?.b64_json) return 'data:image/png;base64,' + data.data[0].b64_json;
  for (var part of data.candidates?.[0]?.content?.parts || []) {
    var inline = part.inlineData || part.inline_data;
    if (inline?.data) return 'data:' + (inline.mimeType || inline.mime_type || 'image/png') + ';base64,' + inline.data;
  }
  throw new Error('Gemini returned no image. ' + (data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason || 'Check the selected image model.'));
}

function appendNativeTurn(contents, role, parts) {
  if (!parts || !parts.length) parts = [{ text: '' }];
  if (contents.length > 0 && contents[contents.length - 1].role === role) {
    contents[contents.length - 1].parts = contents[contents.length - 1].parts.concat(parts);
  } else {
    contents.push({ role: role, parts: parts });
  }
}

function buildNativePayload(messages) {
  var contents = [];
  var systemParts = [];
  var callNames = new Map();
  var callIds = new Map();
  for (var i = 0; i < (messages || []).length; i++) {
    var m = messages[i];
    if (!m) continue;
    if (m.role === 'system') {
      if (m.content) {
        var sysText = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
        systemParts.push({ text: sysText });
      }
      continue;
    }
    var role = m.role === 'assistant' ? 'model' : 'user';
    if (m.role === 'tool') {
      var toolResultText = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
      appendNativeTurn(contents, 'user', [{
        functionResponse: {
          id: callIds.get(m.tool_call_id),
          name: m.tool_name || m.name || callNames.get(m.tool_call_id) || 'tool',
          response: { content: toolResultText }
        }
      }]);
      continue;
    }

    var parts = [];
    if (m.content) parts.push({ text: m.content });

    if (m.tool_calls && m.tool_calls.length) {
      for (var tci = 0; tci < m.tool_calls.length; tci++) {
        var tCall = m.tool_calls[tci];
        var fnName = (tCall.function && tCall.function.name) || tCall.name || '';
        var rawArgs = (tCall.function && tCall.function.arguments) || tCall.arguments || {};
        var parsedArgs = typeof rawArgs === 'string' ? safeJsonParse(rawArgs, {}) : (rawArgs || {});
        if (tCall.id) callNames.set(tCall.id, fnName);
        var fcPart = { functionCall: { name: fnName, args: parsedArgs } };
        if (tCall.id && !tCall.id.startsWith('gem_')) {
          fcPart.functionCall.id = tCall.id;
          callIds.set(tCall.id, tCall.id);
        }
        var sig = tCall.thoughtSignature || (tCall.extra_content && tCall.extra_content.google && tCall.extra_content.google.thought_signature);
        if (sig) {
          fcPart.thoughtSignature = sig;
        }
        parts.push(fcPart);
      }
    }

    if (m.role === 'user') {
      for (var file of m.attachments || []) {
        if (file.uri) {
          parts.push({ fileData: { mimeType: file.mime, fileUri: file.uri } });
        } else {
          var matchData = /^data:([^;]+);base64,/.exec(file.file_data);
          if (!matchData) throw new Error('Invalid Gemini attachment.');
          parts.push({ inlineData: { mimeType: matchData[1], data: file.file_data.slice(matchData[0].length) } });
        }
      }
    }
    var rawImages = m.images || (m.image ? [m.image] : null);
    if (rawImages && !Array.isArray(rawImages)) rawImages = [rawImages];
    if (rawImages && rawImages.length) {
      for (var imgIdx = 0; imgIdx < rawImages.length; imgIdx++) {
        var img = rawImages[imgIdx];
        var cleanB64 = String(img).replace(/^data:[^;]+;base64,/, '');
        var mimeType = 'image/png';
        var match = String(img).match(/^data:([^;]+);base64,/);
        if (match && match[1]) mimeType = match[1];
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: cleanB64
          }
        });
      }
    }

    appendNativeTurn(contents, role, parts);
  }
  return {
    contents: contents,
    systemInstruction: systemParts.length ? { parts: systemParts } : null
  };
}

function extractNativeParts(candidate, result, parseState) {
  if (!candidate || !candidate.content || !candidate.content.parts) return;
  for (var pi = 0; pi < candidate.content.parts.length; pi++) {
    var part = candidate.content.parts[pi];
    var textVal = part.text || '';
    var thoughtVal = typeof part.thought === 'string' ? part.thought : '';
    if (part.thought === true || thoughtVal) {
      result.thinking = (result.thinking || '') + (textVal || thoughtVal);
      result.thinkingKey = 'thought';
    } else if (textVal) {
      result.content = (result.content || '') + textVal;
    }
    if (part.functionCall) {
      result.tool_calls = result.tool_calls || [];
      var callSeq = ++parseState.callCounter;
      var toolCallOut = {
        id: part.functionCall.id || 'gem_' + parseState.prefix + '_' + callSeq,
        index: callSeq - 1,
        function: { name: part.functionCall.name, arguments: part.functionCall.args || {} }
      };
      if (part.thoughtSignature) {
        toolCallOut.thoughtSignature = part.thoughtSignature;
      }
      result.tool_calls.push(toolCallOut);
    }
  }
}

function parseChunkNative(data, parseState) {
  var result = {};
  var reason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
  if (data?.error) throw new Error(data.error.message || 'Gemini stream error');
  if (reason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(reason)) {
    throw new Error('Gemini response interrupted (' + reason + ').');
  }
  if (data && data.usageMetadata) {
    var meta = data.usageMetadata;
    var output = meta.candidatesTokenCount;
    if (Number.isFinite(output) && Number.isFinite(meta.thoughtsTokenCount)) {
      var combined = output + meta.thoughtsTokenCount;
      if (!Number.isFinite(meta.totalTokenCount) || meta.totalTokenCount >= meta.promptTokenCount + combined) output = combined;
    }
    result.usage = {
      prompt_tokens: data.usageMetadata.promptTokenCount,
      completion_tokens: output,
      total_tokens: data.usageMetadata.totalTokenCount,
      reasoning_tokens: meta.thoughtsTokenCount
    };
    var cached = data.usageMetadata.cachedContentTokenCount;
    if (Number.isFinite(cached) && cached >= 0) result.usage.cached_input_tokens = cached;
  }
  if (data?.candidates?.[0]) {
    extractNativeParts(data.candidates[0], result, parseState);
  }
  return result;
}
