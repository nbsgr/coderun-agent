import * as bedrock from './responses/bedrockReasoning.js';
import * as endpoint from './providerEndpoint.js';
// ==========================================
// OPENAI RESPONSES API PROVIDER ADAPTER
// Streams OpenAI /v1/responses events via openai SDK using standard CodeRun chunk format
// ==========================================

import OpenAI from 'openai';
import * as mc from './modelClassifier.js';
import * as pu from './providerUtils.js';
import * as br from './responses/buildResponsesRequest.js';
import * as sp from './responses/createResponsesStreamParser.js';

// Create configured OpenAI client with normalized baseUrl and CodeRun timeouts
function createResponsesClient(config, reqOpts) {
  if (reqOpts && reqOpts.responsesClientOverride) {
    return reqOpts.responsesClientOverride;
  }
  var rawBase = config && config.baseUrl ? String(config.baseUrl).trim().replace(/\/+$/, '') : 'https://api.openai.com/v1';
  if (rawBase && !rawBase.startsWith('http://') && !rawBase.startsWith('https://')) {
    rawBase = 'https://' + rawBase;
  }
  var options = {
    baseURL: endpoint.base(rawBase),
    apiKey: (config && config.apiKey) || '',
    dangerouslyAllowBrowser: true,
    timeout: mc.getProviderTimeout(config),
    maxRetries: reqOpts?.managedRetries ? 0 : 2,
    fetch: reqOpts?.generationFetch,
    defaultHeaders: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
  };
  if (config && config.organization) options.organization = config.organization;
  if (config && config.project) options.project = config.project;
  return new OpenAI(options);
}

// Detect HTTP 400 rejecting reasoning.summary on custom gateways so request can retry without it
function isSummaryUnsupportedError(err) {
  var status = err && (err.status || err.statusCode);
  if (status && Number(status) !== 400) {
    return false;
  }
  var msg = String((err && err.message) || err || '').toLowerCase();
  return msg.indexOf('summary') !== -1 && (msg.indexOf('reasoning') !== -1 || msg.indexOf('unknown') !== -1 || msg.indexOf('unsupported') !== -1);
}

// Stream chat turns through OpenAI /v1/responses yielding uniform CodeRun stream chunks
export async function* chat(config, messages, tools, reqOpts) {
  var client = createResponsesClient(config, reqOpts);
  var body = br.buildResponsesRequest(config, messages, tools, { omitReasoningSummary: false });
  var requestOptions = (reqOpts && reqOpts.signal) ? { signal: reqOpts.signal } : undefined;
  var stream;

  try {
    stream = await client.responses.create(body, requestOptions);
  } catch (createErr) {
    if (isSummaryUnsupportedError(createErr) && body.reasoning && body.reasoning.summary) {
      console.warn('[PROVIDER] /v1/responses rejected reasoning.summary; retrying without summary parameter.');
      var fallbackBody = br.buildResponsesRequest(config, messages, tools, { omitReasoningSummary: true });
      stream = await client.responses.create(fallbackBody, requestOptions);
    } else {
      if (createErr) {
        if (!createErr.model) createErr.model = config && config.model;
        if (!createErr.provider) createErr.provider = (config && config.provider) || 'openai';
        if (!createErr.baseUrl) createErr.baseUrl = (config && config.baseUrl) || '';
      }
      throw createErr;
    }
  }

  var initialTimeoutMs = mc.getProviderTimeout(config);
  var idleTimeoutMs = mc.getProviderStreamIdleTimeout(config);
  var streamSignal = (reqOpts && reqOpts.signal) ? reqOpts.signal : null;
  var monitoredStream = pu.withStreamTimeout(stream, initialTimeoutMs, idleTimeoutMs, streamSignal);
  var parser = sp.createResponsesStreamParser();
  var collector = config.bedrockResponses ? bedrock.createCollector(config) : null;
  var completed = false;

  try {
    for await (var ev of monitoredStream) {
      if (collector && ev.type === 'response.completed') {
        if (!ev.response || ev.response.error || (ev.response.status && ev.response.status !== 'completed')) {
          throw new Error(ev.response?.error?.message || 'Bedrock returned an incomplete response.');
        }
        completed = true;
      }
      var chunk = parser.parseEvent(ev);
      var signature = collector?.accept(ev, chunk);
      if (signature) chunk = { ...chunk, signature, blockIndex: bedrock.block };
      if (!chunk && completed) break;
      if (!chunk) continue;
      if (chunk.error) {
        var streamFailErr = new Error(chunk.error);
        streamFailErr.model = config && config.model;
        streamFailErr.provider = (config && config.provider) || 'openai';
        streamFailErr.baseUrl = (config && config.baseUrl) || '';
        throw streamFailErr;
      }
      yield chunk;
      if (completed) break;
      if (chunk.incompleteReason) throw new Error('Incomplete provider response: ' + chunk.incompleteReason);
    }
    if (collector && !completed) throw new Error('Bedrock stream ended before response.completed.');
  } catch (streamErr) {
    if (streamErr) {
      if (!streamErr.model) streamErr.model = config && config.model;
      if (!streamErr.provider) streamErr.provider = (config && config.provider) || 'openai';
      if (!streamErr.baseUrl) streamErr.baseUrl = (config && config.baseUrl) || '';
    }
    throw streamErr;
  }
}
