// tokenEstimator.js
// Estimates prompt tokens, calibrates against actual provider counts, and resolves model context limits.
// Pure functions, traditional function declarations only.

import { getConfiguredOutputTokenLimit } from '../../providers/providerUtils.js';

// ==========================================
// PROMPT TOKEN ESTIMATION & BUDGET LIMITS
// ==========================================

function projectApiMessageForEstimate(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  var wireMsg = {};
  if (msg.role !== undefined) wireMsg.role = msg.role;
  if (msg.content !== undefined) {
    wireMsg.content = msg.content;
  } else if (msg.role === 'assistant') {
    wireMsg.content = null;
  }
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    wireMsg.tool_calls = msg.tool_calls;
  }
  if (msg.tool_call_id !== undefined) wireMsg.tool_call_id = msg.tool_call_id;
  if (msg.name !== undefined) wireMsg.name = msg.name;
  return wireMsg;
}

export function estimatePromptTokens(messages, toolDefinitions) {
  var list = messages || [];
  var imageTokenEstimate = 0;
  var sanitizedMessages = [];
  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg || typeof msg !== 'object') {
      sanitizedMessages.push(msg);
      continue;
    }
    var wireMsg = projectApiMessageForEstimate(msg);
    var hasImgs = (Array.isArray(msg.images) && msg.images.length > 0) || Boolean(msg.image);
    if (hasImgs) {
      var imgCount = Array.isArray(msg.images) ? msg.images.length : (msg.image ? 1 : 0);
      imageTokenEstimate += imgCount * 1500;
    }
    sanitizedMessages.push(wireMsg);
  }
  var msgsChars = JSON.stringify(sanitizedMessages).length;
  var toolsList = Array.isArray(toolDefinitions) ? toolDefinitions : [];
  var toolsChars = toolsList.length > 0 ? JSON.stringify(toolsList).length : 0;
  // Use 3.8 chars/token for repetitive JSON tool schemas and conservative 2.6 chars/token for wire messages.
  return Math.ceil(msgsChars / 2.6) + Math.ceil(toolsChars / 3.8) + imageTokenEstimate;
}

export function calibratePromptEstimate(rawEstimate, lastActualPromptTokens, lastRawEstimate) {
  var raw = Number(rawEstimate) || 0;
  if (raw <= 0) return 0;
  var prevActual = Number(lastActualPromptTokens) || 0;
  var prevRaw = Number(lastRawEstimate) || 0;
  if (prevActual > 0 && prevRaw > 0) {
    var scale = Math.min(1.15, Math.max(0.5, prevActual / prevRaw));
    return Math.max(1, Math.round(raw * scale));
  }
  return raw;
}

export function getOutputTokenReservation(config) {
  return getConfiguredOutputTokenLimit(config).limit;
}

export function parseContextLimitErrorTokens(rawMsg) {
  var text = String(rawMsg || '');
  var result = { actualTokens: 0, limitTokens: 0 };
  if (!text) return result;

  var actualPatterns = [
    /your messages resulted in (\d[\d,]*) tokens/i,
    /input token count[^\d]*(\d[\d,]*)/i,
    /prompt contains (\d[\d,]*) tokens/i,
    /requested (\d[\d,]*) tokens/i
  ];
  for (var ai = 0; ai < actualPatterns.length; ai++) {
    var actualMatch = text.match(actualPatterns[ai]);
    if (actualMatch && actualMatch[1]) {
      result.actualTokens = parseInt(actualMatch[1].replace(/,/g, ''), 10) || 0;
      break;
    }
  }

  var limitPatterns = [
    /limit of (\d[\d,]*) tokens/i,
    /maximum context length is (\d[\d,]*) tokens/i,
    /max(?:imum)?(?: input)? tokens[^\d]*(\d[\d,]*)/i
  ];
  for (var li = 0; li < limitPatterns.length; li++) {
    var limitMatch = text.match(limitPatterns[li]);
    if (limitMatch && limitMatch[1]) {
      result.limitTokens = parseInt(limitMatch[1].replace(/,/g, ''), 10) || 0;
      break;
    }
  }

  return result;
}

export function getExtensionModelInputLimit(modelName, config) {
  var configured = config && (config.contextLength || config.num_ctx || config.maxInputTokens);
  if (configured && Number(configured) > 0) {
    return Number(configured);
  }
  var lower = String(modelName || '').toLowerCase();
  if (!lower) return 131072;
  if (lower.indexOf('gpt-5') !== -1) return 272000;
  if (lower.indexOf('gpt-4.1') !== -1) return 1047576;
  if (lower.indexOf('o4-mini') !== -1 || lower.indexOf('o3') !== -1 || lower.indexOf('o1') !== -1) return 200000;
  if (lower.indexOf('gpt-4o') !== -1 || lower.indexOf('gpt-4-turbo') !== -1 || lower.indexOf('chatgpt-4o') !== -1) return 128000;
  if (lower.indexOf('claude-4') !== -1 || lower.indexOf('claude-3-7') !== -1 || lower.indexOf('claude-3.7') !== -1 ||
      lower.indexOf('claude-3-5') !== -1 || lower.indexOf('claude-3.5') !== -1 || lower.indexOf('claude-3') !== -1) {
    return 200000;
  }
  if (lower.indexOf('gemini-2.5') !== -1 || lower.indexOf('gemini-2.0') !== -1 || lower.indexOf('gemini-1.5') !== -1) {
    return 1000000;
  }
  if (lower.indexOf('deepseek') !== -1 || lower.indexOf('qwen3') !== -1 || lower.indexOf('qwen2.5') !== -1) {
    return 131072;
  }
  return 131072;
}

export function getEffectiveSessionUsage(sessionUsage, activeTrace) {
  var inT = (sessionUsage && sessionUsage.prompt_tokens) || 0;
  var outT = (sessionUsage && sessionUsage.completion_tokens) || 0;
  var totT = (sessionUsage && sessionUsage.total_tokens) || (inT + outT);
  var reqCount = (sessionUsage && sessionUsage.requests) || 0;
  if (totT === 0 && activeTrace && activeTrace.metrics && activeTrace.metrics.totalTokens) {
    inT = activeTrace.metrics.totalTokens.input || 0;
    outT = activeTrace.metrics.totalTokens.output || 0;
    totT = activeTrace.metrics.totalTokens.total || (inT + outT);
  }
  var res = {
    prompt_tokens: inT,
    completion_tokens: outT,
    total_tokens: totT,
    requests: reqCount,
    input: inT,
    output: outT,
    total: totT
  };
  if (sessionUsage && sessionUsage.reasoning_tokens) {
    res.reasoning_tokens = sessionUsage.reasoning_tokens;
  }
  return res;
}
