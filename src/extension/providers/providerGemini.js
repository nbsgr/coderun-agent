import * as mf from './modelDiscoveryFailure.js';
import OpenAI from 'openai';
import { handleApiResponseError, safeReadJson, safeJsonParse } from '../agents/config/utils.js';
import { getProviderTimeout, getProviderStreamIdleTimeout } from './modelClassifier.js';
import { createCompositeTimeoutSignal, withStreamTimeout, iterSseJsonEvents, extractOpenAIStyleChunk, convertOpenAIStyleMessages } from './providerUtils.js';

var fallbackNativeCallSeq = 0;

function getGeminiOpenAiBaseUrl(baseUrl) {
  var url = String(baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai/').replace(/\/+$/, '');
  if (!url.endsWith('/openai')) {
    if (url.endsWith('/v1beta')) {
      url += '/openai';
    } else if (url.includes('/v1beta/')) {
      url = url.split('/v1beta')[0] + '/v1beta/openai';
    }
  }
  return url;
}

function createClient(config) {
  return new OpenAI({
    baseURL: getGeminiOpenAiBaseUrl(config.baseUrl),
    apiKey: config.apiKey || '',
    dangerouslyAllowBrowser: true
  });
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
    if (!schema.hasOwnProperty(key)) continue;

    // Discard fields known to cause Gemini Protobuf rejection
    if (key === 'additionalProperties' || key === '$schema' || key === 'title' || key === '$defs' || key === 'definitions') {
      continue;
    }

    if (key === 'properties' && schema.properties && typeof schema.properties === 'object') {
      var cleanProps = {};
      for (var propKey in schema.properties) {
        if (schema.properties.hasOwnProperty(propKey)) {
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

export async function* chat(config, messages, tools, reqOpts) {
  var baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : '';
  var timeoutMs = getProviderTimeout(config);
  var idleTimeoutMs = getProviderStreamIdleTimeout(config);
  var cleanModel = String(config.model || 'gemini-1.5-flash').trim().replace(/^models\//, '');
  var cleanTools = (tools && tools.length) ? sanitizeGeminiTools(tools) : [];

  var emitted = false;
  if (baseUrl.includes('/openai') || !baseUrl.includes('streamGenerateContent')) {
    try {
      var client = createClient(config);
      var body = {
        model: cleanModel,
        messages: convertMessagesOpenAI(messages),
        stream: true,
        stream_options: { include_usage: true }
      };
      if (cleanTools.length) body.tools = cleanTools;

      var openaiComposite = createCompositeTimeoutSignal(reqOpts && reqOpts.signal, timeoutMs);
      var stream;
      try {
        stream = await client.chat.completions.create(body, { signal: openaiComposite.signal });
      } finally {
        openaiComposite.cleanup();
      }
      for await (var chunk of withStreamTimeout(stream, timeoutMs, idleTimeoutMs, reqOpts && reqOpts.signal)) {
        var parsedOpenAI = parseChunkOpenAI(chunk);
        if (parsedOpenAI.content || parsedOpenAI.thinking || parsedOpenAI.tool_calls || parsedOpenAI.usage) {
          emitted = true;
          yield parsedOpenAI;
        }
      }
      return;
    } catch (e) {
      var isCallerAborted = Boolean(reqOpts && reqOpts.signal && (reqOpts.signal.aborted || reqOpts.signal.stopped));
      var errStatus = e ? (e.status || (e.response && e.response.status)) : undefined;
      var isTerminalStatus = errStatus === 400 || errStatus === 401 || errStatus === 403 || errStatus === 429;
      if (emitted || isCallerAborted || (e && e.name === 'AbortError') || isTerminalStatus) {
        throw e;
      }
      console.warn('[GEMINI] OpenAI endpoint failed, trying native REST endpoint fallback:', e.message);
    }
  }

  var cleanRestBaseUrl = baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://generativelanguage.googleapis.com/v1beta';
  if (cleanRestBaseUrl.endsWith('/openai')) {
    cleanRestBaseUrl = cleanRestBaseUrl.substring(0, cleanRestBaseUrl.length - 7).replace(/\/+$/, '');
  }
  var url = cleanRestBaseUrl + '/models/' + encodeURIComponent(cleanModel) + ':streamGenerateContent?alt=sse'
    + (config.apiKey ? '&key=' + encodeURIComponent(config.apiKey) : '');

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

  var geminiHeaders = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    geminiHeaders['x-goog-api-key'] = config.apiKey;
    geminiHeaders['Authorization'] = 'Bearer ' + config.apiKey;
  }

  var nativeComposite = createCompositeTimeoutSignal(reqOpts && reqOpts.signal, timeoutMs);
  var response;
  try {
    response = await fetch(url, {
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

  var nativeParseState = { callCounter: 0 };
  for await (var sseEvt of iterSseJsonEvents(response, 'GEMINI', idleTimeoutMs, reqOpts && reqOpts.signal)) {
    var parsedChunk = parseChunkNative(sseEvt.data, nativeParseState);
    if (parsedChunk.content || parsedChunk.thinking || parsedChunk.tool_calls || parsedChunk.usage) {
      yield parsedChunk;
    }
  }
}

export async function listModels(config) {
  try {
    var client = createClient(config);
    var response = await client.models.list({ timeout: 15000 });
    var models = [];
    if (response && response.data) {
      for (var i = 0; i < response.data.length; i++) {
        var rawId = response.data[i].id || response.data[i].name || '';
        var cleanId = rawId.replace(/^models\//, '');
        if (cleanId) models.push(cleanId);
      }
      if (models.length) return models;
    }
  } catch (openaiListErr) {
    console.debug('[GEMINI] OpenAI models.list failed, falling back to native REST:', mf.modelDiscoveryFailure(openaiListErr));
  }

  var defaultGeminiModels = [
    'gemini-2.0-flash',
    'gemini-1.5-pro',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b'
  ];

  try {
    var baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : 'https://generativelanguage.googleapis.com/v1beta';
    if (baseUrl.endsWith('/openai')) {
      baseUrl = baseUrl.substring(0, baseUrl.length - 7).replace(/\/+$/, '');
    }
    var url = baseUrl + '/models' + (config.apiKey ? '?key=' + encodeURIComponent(config.apiKey) : '');
    var headers = {};
    if (config.apiKey) {
      headers['x-goog-api-key'] = config.apiKey;
      headers['Authorization'] = 'Bearer ' + config.apiKey;
    }
    var res = await fetch(url, { headers: headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      console.warn('[CODERUN] Gemini REST /models returned ' + res.status + ', using standard model list');
      return defaultGeminiModels;
    }
    var data = await safeReadJson(res, 'Gemini');
    var nativeModels = [];
    if (data.models) {
      for (var j = 0; j < data.models.length; j++) {
        var name = data.models[j].name || '';
        var cleanName = name.replace(/^models\//, '');
        var ctx = data.models[j].inputTokenLimit || 0;
        if (ctx) {
          nativeModels.push({ id: cleanName, context_window: ctx });
        } else {
          nativeModels.push(cleanName);
        }
      }
    }
    return nativeModels.length ? nativeModels : defaultGeminiModels;
  } catch (err) {
    console.warn('[CODERUN] Failed to fetch models from Gemini endpoint, falling back to defaults:', mf.modelDiscoveryFailure(err));
    return defaultGeminiModels;
  }
}

export async function embeddings(config, texts) {
  try {
    var client = createClient(config);
    var response = await client.embeddings.create({
      model: config.model || 'text-embedding-004',
      input: texts
    }, { timeout: 15000 });
    var embeddingList = [];
    if (response && response.data) {
      for (var i = 0; i < response.data.length; i++) {
        embeddingList.push(response.data[i].embedding);
      }
      return embeddingList;
    }
  } catch (openaiEmbedErr) {
    console.debug('[GEMINI] OpenAI embeddings failed, falling back to native REST:', openaiEmbedErr.message);
  }

  var model = String(config.model || 'embedding-001').replace(/^models\//, '');
  var baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : 'https://generativelanguage.googleapis.com/v1beta';
  if (baseUrl.endsWith('/openai')) {
    baseUrl = baseUrl.substring(0, baseUrl.length - 7).replace(/\/+$/, '');
  }
  var url = baseUrl + '/models/' + encodeURIComponent(model) + ':batchEmbedContents'
    + (config.apiKey ? '?key=' + encodeURIComponent(config.apiKey) : '');

  var requests = [];
  for (var k = 0; k < texts.length; k++) {
    requests.push({ model: 'models/' + model, content: { parts: [{ text: texts[k] }] } });
  }

  var nativeHeaders = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    nativeHeaders['x-goog-api-key'] = config.apiKey;
  }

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

export async function images(config, prompt) {
  throw new Error('Image generation not supported by Gemini in this provider');
}

function parseChunkOpenAI(data) {
  return extractOpenAIStyleChunk(data);
}

function convertMessagesOpenAI(messages) {
  return convertOpenAIStyleMessages(messages, { preserveThoughtSignature: true });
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
          name: m.tool_name || m.name || 'tool',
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
        var fcPart = { functionCall: { name: fnName, args: parsedArgs } };
        var sig = tCall.thoughtSignature || (tCall.extra_content && tCall.extra_content.google && tCall.extra_content.google.thought_signature);
        if (sig) {
          fcPart.thoughtSignature = sig;
        }
        parts.push(fcPart);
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
      var callSeq = parseState ? ++parseState.callCounter : ++fallbackNativeCallSeq;
      var toolCallOut = {
        id: part.functionCall.name + '_' + callSeq,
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
  if (data && data.usageMetadata) {
    result.usage = {
      prompt_tokens: data.usageMetadata.promptTokenCount || 0,
      completion_tokens: data.usageMetadata.candidatesTokenCount || 0,
      total_tokens: data.usageMetadata.totalTokenCount || 0,
      reasoning_tokens: data.usageMetadata.thoughtsTokenCount || 0
    };
  }
  if (Array.isArray(data)) {
    for (var di2 = 0; di2 < data.length; di2++) {
      var item = data[di2];
      if (!item || !item.candidates || !item.candidates[0]) continue;
      extractNativeParts(item.candidates[0], result, parseState);
    }
  } else if (data && data.candidates && data.candidates[0]) {
    extractNativeParts(data.candidates[0], result, parseState);
  }
  return result;
}