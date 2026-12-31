import * as capacity from '../manager/subagents/providerCapacity.js';
import * as mf from './modelDiscoveryFailure.js';
import OpenAI from 'openai';
import { handleApiResponseError, safeReadJson } from '../agents/config/utils.js';
import { getProviderTimeout } from './modelClassifier.js';
import { withStreamTimeout, extractOpenAIStyleChunk, convertOpenAIStyleMessages, applyConfiguredOutputTokenLimit } from './providerUtils.js';
import * as rocl from '../context/compaction/budget/resolveOllamaContextLimit.js';

function getCleanOllamaBaseUrl(baseUrl) {
  var clean = String(baseUrl || 'http://localhost:11434').trim().replace(/\/+$/, '');
  if (clean && !clean.startsWith('http://') && !clean.startsWith('https://')) {
    clean = 'http://' + clean;
  }
  if (clean.endsWith('/v1')) {
    clean = clean.substring(0, clean.length - 3);
  }
  return clean;
}

export async function* completeSuffix(config, before, after, signal) {
  var endpoint = new URL(getCleanOllamaBaseUrl(config.baseUrl) + '/api/generate');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password) {
    throw new Error('Native suffix completion requires a local Ollama endpoint.');
  }
  var response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(getProviderTimeout(config))]),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.model, prompt: before, suffix: after, stream: false, options: { num_predict: config.maxTokens } })
  });
  if (!response.ok) throw new Error('Ollama suffix request failed with HTTP ' + response.status);
  var data = await response.json();
  if (typeof data.response !== 'string') throw new Error('Ollama returned no insertion.');
  yield { content: data.response, usage: { total_tokens: (data.prompt_eval_count || 0) + (data.eval_count || 0) } };
}

function getV1OllamaBaseUrl(baseUrl) {
  var clean = getCleanOllamaBaseUrl(baseUrl);
  return clean + '/v1';
}

function createClient(config, reqOpts) {
  return new OpenAI({
    baseURL: getV1OllamaBaseUrl(config.baseUrl),
    apiKey: config.apiKey || 'ollama',
    timeout: 600000,
    maxRetries: 0,
    fetch: reqOpts?.generationFetch,
    dangerouslyAllowBrowser: true
  });
}

export async function* chat(config, messages, tools, reqOpts) {
  var client = createClient(config, reqOpts);
  var body = {
    model: config.model,
    messages: convertMessages(messages),
    stream: true,
    stream_options: { include_usage: true }
  };
  applyConfiguredOutputTokenLimit(body, config);
  if (tools && tools.length) body.tools = tools;

  var signal = (reqOpts && reqOpts.signal) ? reqOpts.signal : undefined;
  var requestOptions = signal ? { signal: signal } : undefined;
  var initialTimeout = getProviderTimeout(config);
  var hasStreamedThinking = false;
  var stream = await client.chat.completions.create(body, requestOptions);

  for await (var chunk of withStreamTimeout(stream, initialTimeout, 120000, signal)) {
    var parsed = parseChunk(chunk);
    if (parsed.thinking) {
      if (parsed._isSummary && hasStreamedThinking) {
        delete parsed.thinking;
        delete parsed.thinkingKey;
      } else {
        hasStreamedThinking = true;
      }
    }
    if (parsed.content || parsed.thinking || parsed.tool_calls || parsed.usage) {
      yield parsed;
    }
  }
}

// Fetch active runtime context_length from Ollama /api/ps for loaded models
export async function fetchRunningPsContextLength(baseUrl, modelName) {
  try {
    var cleanBase = getCleanOllamaBaseUrl(baseUrl);
    var res = await fetch(cleanBase + '/api/ps', { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return 0;
    var psData = await res.json();
    capacity.observe({ baseUrl: cleanBase }, psData.models);
    return rocl.extractContextFromPsPayload(psData, modelName);
  } catch (psErr) {
    console.debug('[OLLAMA] /api/ps inspection skipped:', mf.modelDiscoveryFailure(psErr));
    return 0;
  }
}

async function fetchShowContextLength(baseUrl, modelName) {
  try {
    var showRes = await fetch(baseUrl + '/api/show', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName }),
      signal: AbortSignal.timeout(1500)
    });
    if (!showRes.ok) return 0;
    var showData = await safeReadJson(showRes, 'Ollama');
    if (showData && showData.details && showData.details.context_length) {
      return Number(showData.details.context_length) || 0;
    }
    if (showData && showData.model_info && typeof showData.model_info === 'object') {
      var infoKeys = Object.keys(showData.model_info);
      for (var ki = 0; ki < infoKeys.length; ki++) {
        if (infoKeys[ki].endsWith('.context_length') && Number(showData.model_info[infoKeys[ki]]) > 0) {
          return Number(showData.model_info[infoKeys[ki]]);
        }
      }
    }
  } catch (showErr) {
    console.debug('[OLLAMA] /api/show context lookup skipped for', modelName, ':', mf.modelDiscoveryFailure(showErr));
  }
  return 0;
}

export async function listModels(config) {
  // Try native /api/tags first — raw fetch preserves context_length in details
  try {
    var baseUrl = getCleanOllamaBaseUrl(config.baseUrl);
    var url = baseUrl + '/api/tags';
    var res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (res.ok) {
      var data = await safeReadJson(res, 'Ollama');
      var tagModels = [];
      if (data.models) {
        var missingShowTasks = [];
        for (var j = 0; j < data.models.length; j++) {
          var item = data.models[j];
          var name = item.name;
          var ctx2 = (item.details && item.details.context_length) || item.context_length || 0;
          if (ctx2) {
            tagModels.push({ id: name, context_window: ctx2 });
          } else {
            missingShowTasks.push({ idx: tagModels.length, name: name });
            tagModels.push(name);
          }
        }
        if (missingShowTasks.length > 0 && missingShowTasks.length <= 15) {
          async function enrichMissingTagModel(entry) {
            var showCtx = await fetchShowContextLength(baseUrl, entry.name);
            if (showCtx > 0) {
              tagModels[entry.idx] = { id: entry.name, context_window: showCtx };
            }
          }
          await Promise.all(missingShowTasks.map(enrichMissingTagModel));
        }
      }
      if (tagModels.length) return tagModels;
    }
  } catch (tagsErr) {
    console.debug('[OLLAMA] /api/tags fallback to /v1/models:', mf.modelDiscoveryFailure(tagsErr));
  }

  try {
    var client = createClient(config);
    var response = await client.models.list();
    var models = [];
    if (response && response.data) {
      for (var i = 0; i < response.data.length; i++) {
        var mItem = response.data[i];
        var mId = mItem.id || mItem.name;
        models.push(mId);
      }
      if (models.length) return models;
    }
  } catch (v1Err) {
    console.debug('[OLLAMA] /v1/models list failed:', mf.modelDiscoveryFailure(v1Err));
  }

  throw new Error('Could not list Ollama models. Check that Ollama is running.');
}

export async function embeddings(config, texts) {
  try {
    var client = createClient(config);
    var response = await client.embeddings.create({
      model: config.model,
      input: texts
    });
    var embeddingList = [];
    if (response && response.data) {
      for (var i = 0; i < response.data.length; i++) {
        embeddingList.push(response.data[i].embedding);
      }
      return embeddingList;
    }
  } catch (_) {
    // Fallback to native /api/embeddings
  }

  var baseUrl = getCleanOllamaBaseUrl(config.baseUrl);
  var url = baseUrl + '/api/embeddings';
  var results = [];
  for (var k = 0; k < texts.length; k++) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model, prompt: texts[k] }),
      signal: AbortSignal.timeout(60000)
    });
    if (!res.ok) throw await handleApiResponseError(res, 'Ollama');
    var data = await safeReadJson(res, 'Ollama');
    results.push(data.embedding || []);
  }
  return results;
}

export async function images(config, prompt) {
  throw new Error('Image generation not supported by Ollama in this provider');
}

function parseChunk(data) {
  return extractOpenAIStyleChunk(data);
}

function convertMessages(messages) {
  return convertOpenAIStyleMessages(messages, { includeToolName: true, strictOpenAI: false });
}
