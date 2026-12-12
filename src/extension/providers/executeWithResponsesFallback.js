// ==========================================
// RESPONSES FALLBACK COORDINATOR
// Shared execution & HTTP 400 recovery across OpenAI and OpenAI-Compatible providers
// ==========================================

import * as ec from './responses/responsesEndpointCache.js';

// Detect HTTP 400 errors caused by combining function tools with reasoning_effort on /chat/completions
export function classifyReasoningToolsError(err) {
  if (!err) {
    return false;
  }
  var status = err.status || err.statusCode || (err.response && err.response.status);
  if (status && Number(status) !== 400) {
    return false;
  }
  var msg = String(err.message || err || '').toLowerCase();
  return (
    (msg.indexOf('function tools') !== -1 && msg.indexOf('reasoning_effort') !== -1) ||
    msg.indexOf('/v1/responses') !== -1 ||
    (msg.indexOf('reasoning_effort') !== -1 && msg.indexOf("'none'") !== -1)
  );
}

// Detect whether a /v1/responses attempt failed because the server does not implement that endpoint
function isResponsesEndpointUnavailable(err) {
  if (!err) {
    return false;
  }
  var status = Number(err.status || err.statusCode || (err.response && err.response.status) || 0);
  if (status === 404 || status === 405 || status === 501) {
    return true;
  }
  var msg = String(err.message || '').toLowerCase();
  return msg.indexOf('404') !== -1 || msg.indexOf('not found') !== -1 || msg.indexOf('not implemented') !== -1 || msg.indexOf('unrecognized request url') !== -1;
}

// Ensure provider error carries model, provider, and baseUrl metadata
function attachErrorMetadata(err, config, defaultProvider) {
  if (err && typeof err === 'object') {
    if (!err.model && config) err.model = config.model;
    if (!err.provider) err.provider = (config && config.provider) || defaultProvider;
    if (!err.baseUrl && config) err.baseUrl = config.baseUrl || '';
  }
  return err;
}

// Stream chat via cached endpoint mode, falling back from /chat/completions -> /responses -> 'none'
export async function* executeWithResponsesFallback(config, messages, tools, reqOpts, runCompletionsFn, runResponsesFn) {
  var cfg = config || {};
  var explicitEffort = String(cfg.reasoningEffort || cfg.reasoning_effort || '').trim().toLowerCase();
  var cachedMode = ec.getCachedEndpointMode(cfg.baseUrl, cfg.model);
  var apiType = String(cfg.apiType || '').trim().toLowerCase();

  // Route straight to /v1/responses if explicitly requested or previously detected (unless effort='none')
  if ((apiType === 'openai-responses' || cachedMode === 'responses') && explicitEffort !== 'none') {
    yield* runResponsesFn(cfg, messages, tools, reqOpts);
    return;
  }

  // Use previously detected reasoning_effort='none' override when Auto mode is active
  var initialOverrides = (cachedMode === 'chat_no_reasoning' && !explicitEffort)
    ? { reasoningEffort: 'none' }
    : null;

  var yieldedAny = false;
  try {
    for await (var chunk of runCompletionsFn(cfg, messages, tools, reqOpts, initialOverrides)) {
      yieldedAny = true;
      yield chunk;
    }
    return;
  } catch (chatErr) {
    attachErrorMetadata(chatErr, cfg, 'openai');
    if (yieldedAny || !classifyReasoningToolsError(chatErr)) {
      throw chatErr;
    }

    // Recovery 1: Try /v1/responses first so reasoning stays active alongside function tools
    if (explicitEffort !== 'none') {
      console.warn('[PROVIDER] /v1/chat/completions rejected tools+reasoning; retrying via /v1/responses for model:', cfg.model);
      try {
        var responsesYielded = false;
        for await (var respChunk of runResponsesFn(cfg, messages, tools, reqOpts)) {
          responsesYielded = true;
          yield respChunk;
        }
        ec.setCachedEndpointMode(cfg.baseUrl, cfg.model, 'responses');
        return;
      } catch (respErr) {
        if (responsesYielded || !isResponsesEndpointUnavailable(respErr)) {
          throw attachErrorMetadata(respErr, cfg, 'openai');
        }
        console.warn('[PROVIDER] /v1/responses unavailable on endpoint (' + (respErr.status || '404') + '); checking reasoning_effort=none fallback.');
      }
    }

    // Recovery 2: Fall back to reasoning_effort='none' on /chat/completions only under Auto or explicit 'none'
    if (explicitEffort && explicitEffort !== 'none') {
      var lockedErr = new Error(
        (chatErr.message || 'Function tools with reasoning_effort rejected.') +
        ' (/v1/responses is unavailable and reasoningEffort="' + explicitEffort + '" is explicitly locked; set Reasoning Effort to Auto or none in Settings.)'
      );
      lockedErr.status = chatErr.status;
      throw attachErrorMetadata(lockedErr, cfg, 'openai');
    }

    console.warn('[PROVIDER] Falling back to reasoning_effort="none" on /v1/chat/completions for model:', cfg.model);
    for await (var noneChunk of runCompletionsFn(cfg, messages, tools, reqOpts, { reasoningEffort: 'none' })) {
      yield noneChunk;
    }
    ec.setCachedEndpointMode(cfg.baseUrl, cfg.model, 'chat_no_reasoning');
  }
}
