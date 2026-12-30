import OpenAI from 'openai';
import { getProviderTimeout } from './modelClassifier.js';
import { withStreamTimeout, extractOpenAIStyleChunk, convertOpenAIStyleMessages } from './providerUtils.js';

function createClient(config, reqOpts) {
  var baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : 'https://api.groq.com/openai/v1';
  if (baseUrl && !baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
    baseUrl = 'https://' + baseUrl;
  }
  return new OpenAI({
    baseURL: baseUrl,
    apiKey: config.apiKey || '',
    dangerouslyAllowBrowser: true,
    timeout: getProviderTimeout(config),
    maxRetries: reqOpts?.managedRetries ? 0 : 2,
    fetch: reqOpts?.generationFetch,
    defaultHeaders: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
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
  if (tools && tools.length) body.tools = tools;

  var signal = (reqOpts && reqOpts.signal) ? reqOpts.signal : undefined;
  var requestOptions = signal ? { signal: signal } : undefined;
  var initialTimeout = getProviderTimeout(config);
  var hasStreamedThinking = false;
  try {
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
  } catch (err) {
    var msg = (err && err.message) ? err.message : String(err);
    if (msg.indexOf('tool_use') !== -1 || msg.indexOf('tool choice') !== -1 || msg.indexOf('function calling') !== -1) {
      msg += '\n\nNote: Not all Groq models support tool use.\nTry: llama3-groq-70b-8192-tool-use-preview or llama3-groq-8b-8192-tool-use-preview';
    }
    var wrapped = new Error(msg);
    if (err && err.status !== undefined) wrapped.status = err.status;
    if (err && err.code !== undefined) wrapped.code = err.code;
    if (err && err.name && err.name !== 'Error') wrapped.name = err.name;
    throw wrapped;
  }
}

export async function listModels(config) {
  var baseUrl = config.baseUrl ? config.baseUrl.replace(/\/+$/, '') : 'https://api.groq.com/openai/v1';
  if (baseUrl && !baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
    baseUrl = 'https://' + baseUrl;
  }
  var modelsUrl = baseUrl + '/models';
  var headers = {};
  if (config.apiKey) {
    headers['Authorization'] = 'Bearer ' + config.apiKey;
  }
  var res = await fetch(modelsUrl, { headers: headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) {
    throw new Error('Groq /models request failed: ' + res.status + ' ' + res.statusText);
  }
  var data = await res.json();
  var models = [];
  var list = data.data || [];
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    var mId = m.id || m.name || '';
    if (!mId) continue;
    var ctx = m.context_window || m.context_length || 0;
    if (ctx) {
      models.push({ id: mId, context_window: ctx });
    } else {
      models.push(mId);
    }
  }
  return models;
}

export async function embeddings(config, texts) {
  throw new Error('Embeddings not supported by Groq in this provider');
}

export async function images(config, prompt) {
  throw new Error('Image generation not supported by Groq');
}

function parseChunk(data) {
  return extractOpenAIStyleChunk(data);
}

function convertMessages(messages) {
  return convertOpenAIStyleMessages(messages, { strictOpenAI: true });
}
