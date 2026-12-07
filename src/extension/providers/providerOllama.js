import OpenAI from 'openai';
import { handleApiResponseError, safeReadJson } from '../agents/config/utils.js';
import { getProviderTimeout } from './modelClassifier.js';
import { withStreamTimeout, extractOpenAIStyleChunk, convertOpenAIStyleMessages } from './providerUtils.js';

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

function getV1OllamaBaseUrl(baseUrl) {
  var clean = getCleanOllamaBaseUrl(baseUrl);
  return clean + '/v1';
}

function createClient(config) {
  return new OpenAI({
    baseURL: getV1OllamaBaseUrl(config.baseUrl),
    apiKey: config.apiKey || 'ollama',
    timeout: 600000,
    maxRetries: 0,
    dangerouslyAllowBrowser: true
  });
}

export async function* chat(config, messages, tools, reqOpts) {
  var client = createClient(config);
  var body = {
    model: config.model,
    messages: convertMessages(messages),
    stream: true,
    stream_options: { include_usage: true }
  };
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
        for (var j = 0; j < data.models.length; j++) {
          var item = data.models[j];
          var name = item.name;
          var ctx2 = (item.details && item.details.context_length) || item.context_length || 0;
          if (ctx2) {
            tagModels.push({ id: name, context_window: ctx2 });
          } else {
            tagModels.push(name);
          }
        }
      }
      if (tagModels.length) return tagModels;
    }
  } catch (_) {
    // Fall through to OpenAI SDK path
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
  } catch (_2) {
    // Both paths failed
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