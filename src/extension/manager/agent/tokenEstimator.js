// tokenEstimator.js
// Estimates prompt tokens, calibrates against actual provider counts, and resolves model context limits.
// Pure functions, traditional function declarations only.

import { getConfiguredOutputTokenLimit, cloneConfigWithClampedOutputLimit } from '../../providers/providerUtils.js';
import * as rmb from '../../context/compaction/budget/resolveModelBudget.js';
import * as dst from '../../context/compaction/budget/detectSilentTruncation.js';
import * as pct from '../../providers/capabilities/providerCapsTable.js';

// ==========================================
// PROMPT TOKEN ESTIMATION & BUDGET LIMITS
// ==========================================

export function stripContentImagesForEstimate(content) {
  if (typeof content === 'string') {
    if (content.indexOf('data:image/') === 0 && content.indexOf(';base64,') !== -1) {
      return { content: '[image]', imageCount: 1 };
    }
    return { content: content, imageCount: 0 };
  }
  if (!Array.isArray(content)) {
    return { content: content, imageCount: 0 };
  }
  var cleanBlocks = [];
  var imageCount = 0;
  for (var i = 0; i < content.length; i++) {
    var block = content[i];
    if (block && typeof block === 'object') {
      var isImageBlock = block.type === 'image_url' ||
        block.type === 'image' ||
        block.type === 'input_image' ||
        Boolean(block.inlineData) ||
        (block.source && block.source.type === 'base64');
      if (isImageBlock) {
        imageCount += 1;
        cleanBlocks.push('[image]');
        continue;
      }
    }
    cleanBlocks.push(block);
  }
  return { content: cleanBlocks, imageCount: imageCount };
}

function projectApiMessageForEstimate(msg) {
  if (!msg || typeof msg !== 'object') return { wireMsg: msg, contentImageCount: 0 };
  var wireMsg = {};
  var contentImageCount = 0;
  if (msg.role !== undefined) wireMsg.role = msg.role;
  if (msg.content !== undefined) {
    var stripped = stripContentImagesForEstimate(msg.content);
    wireMsg.content = stripped.content;
    contentImageCount = stripped.imageCount;
  } else if (msg.role === 'assistant') {
    wireMsg.content = null;
  }
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    wireMsg.tool_calls = msg.tool_calls;
  }
  if (msg.tool_call_id !== undefined) wireMsg.tool_call_id = msg.tool_call_id;
  if (msg.name !== undefined) wireMsg.name = msg.name;
  return { wireMsg: wireMsg, contentImageCount: contentImageCount };
}

// Estimate prompt tokens from wire message fields, JSON tool schemas, and bounded image weights.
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
    var projected = projectApiMessageForEstimate(msg);
    var wireMsg = projected.wireMsg;
    var hasImgs = (Array.isArray(msg.images) && msg.images.length > 0) || Boolean(msg.image);
    var msgImgCount = projected.contentImageCount;
    if (hasImgs && msgImgCount === 0) {
      msgImgCount = Array.isArray(msg.images) ? msg.images.length : (msg.image ? 1 : 0);
    }
    if (msgImgCount > 0) {
      imageTokenEstimate += msgImgCount * 1500;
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

// Single unified budget & reserve computation shared across startup, in-loop guard, and streamTurn (Bug 5)
export function resolveUnifiedCompactionBudget(config, opts) {
  var cfg = config && typeof config === 'object' ? config : {};
  var o = opts && typeof opts === 'object' ? opts : {};
  var modelName = cfg.model || o.modelName || '';
  var modelInputLimit = (typeof o.window === 'number' && o.window > 0)
    ? o.window
    : getExtensionModelInputLimit(modelName, cfg);
  var configured = getConfiguredOutputTokenLimit(cfg).limit;
  var budgetOpts = Object.assign({
    window: modelInputLimit,
    modelName: modelName,
    configuredMaxTokens: configured
  }, o);
  budgetOpts.window = modelInputLimit;
  budgetOpts.modelName = modelName;
  budgetOpts.configuredMaxTokens = configured;

  var budget = rmb.resolveModelBudget(budgetOpts);
  var configToSend = budget.maxTokensClamped
    ? cloneConfigWithClampedOutputLimit(cfg, budget.clampedMaxTokens)
    : cfg;
  if (budget.warning && !o.suppressWarning) {
    console.warn(budget.warning);
  }
  return {
    configToSend: configToSend,
    budget: budget,
    modelInputLimit: modelInputLimit,
    outputReservation: budget.reserve,
    availableInputBudget: budget.effectiveInputLimit
  };
}

// Compute effective request budget and clamp configured max_tokens in both reserve and outbound request config
export function resolveEffectiveRequestConfigAndBudget(config, modelInputLimit, opts) {
  var o = opts && typeof opts === 'object' ? Object.assign({}, opts) : {};
  if (typeof modelInputLimit === 'number' && modelInputLimit > 0) {
    o.window = modelInputLimit;
  }
  var unified = resolveUnifiedCompactionBudget(config, o);
  return { configToSend: unified.configToSend, budget: unified.budget };
}

// Evaluate incoming provider usage against cache-hit guards and plateau truncation detector
export function trackProviderUsageAndTruncation(sessionCtx, config, rawEstimateTokens, usageObj, serializedWire) {
  if (!sessionCtx) return null;
  if (!sessionCtx._usageCalibrationState) {
    sessionCtx._usageCalibrationState = {
      ratios: [],
      medianRatio: 1.0,
      lastReportedPromptTokens: 0,
      lastRawEstimateTokens: 0,
      consecutivePlateauCount: 0,
      lastPlateauTokens: 0,
      possibleSilentTruncation: false,
      lastWireBytes: ''
    };
  }
  var st = sessionCtx._usageCalibrationState;
  var prevWire = st.lastWireBytes || '';
  var curWire = serializedWire || '';
  var sharesPrefix = Boolean(prevWire && curWire && curWire.length >= prevWire.length && curWire.indexOf(prevWire.slice(0, Math.min(prevWire.length, 1024))) === 0);
  var caps = pct.resolveProviderCapabilities(config && config.provider, config && config.model, config);
  var outcome = dst.evaluateUsageAndTruncation(st, {
    rawEstimateTokens: rawEstimateTokens,
    reportedPromptTokens: usageObj && usageObj.prompt_tokens,
    cachedTokens: usageObj && (usageObj.cached_input_tokens || usageObj.cached_tokens),
    wireSharesPrevPrefix: sharesPrefix,
    providerCaps: caps
  });
  if (curWire) st.lastWireBytes = curWire;
  if (outcome.possibleSilentTruncation) {
    console.warn('[COMPACTION] Possible silent prompt truncation detected near ' + (usageObj && usageObj.prompt_tokens) + ' tokens.');
  }
  return outcome;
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

var EXTENSION_MODEL_INPUT_LIMIT_RULES = [
  { tokens: ['gpt-6'], limit: 1047576 },
  { tokens: ['gpt-5'], limit: 272000 },
  { tokens: ['gpt-4.1'], limit: 1047576 },
  { tokens: ['o4-mini', 'o3', 'o1'], limit: 200000 },
  { tokens: ['gpt-4o', 'gpt-4-turbo', 'chatgpt-4o'], limit: 128000 },
  { tokens: ['claude-4', 'claude-3-7', 'claude-3.7', 'claude-3-5', 'claude-3.5', 'claude-3'], limit: 200000 },
  { tokens: ['gemini-2.5', 'gemini-2.0', 'gemini-1.5'], limit: 1000000 },
  { tokens: ['llama-3.1', 'llama-3.2', 'llama-3.3', 'llama3.1', 'llama3.2', 'llama3.3'], limit: 128000 },
  { tokens: ['deepseek', 'qwen3', 'qwen2.5', 'qwen-2.5', 'mistral-large', 'phi-3', 'phi-4'], limit: 131072 },
  { tokens: ['mistral', 'codestral', 'mixtral'], limit: 32768 },
  { tokens: ['gpt-3.5'], limit: 16384 },
  { tokens: ['llama-3', 'llama3', 'gpt-4'], limit: 8192 }
];

var DEFAULT_UNSPECIFIED_INPUT_LIMIT = 131072;
var CONSERVATIVE_UNKNOWN_MODEL_LIMIT = 32768;
var _loggedUnknownModelFallbacks = Object.create(null);

// Resolve the model's input context budget from explicit provider metadata, ordered family rules, or conservative unknown-model fallback.
export function getExtensionModelInputLimit(modelName, config) {
  var configured = config && (
    config.contextLength ||
    config.num_ctx ||
    config.maxInputTokens ||
    config.context_length ||
    config.context_window ||
    config.input_token_limit ||
    config.max_input_tokens
  );
  if (configured && Number(configured) > 0) {
    return Number(configured);
  }
  var lower = String(modelName || '').toLowerCase().trim();
  if (!lower) return DEFAULT_UNSPECIFIED_INPUT_LIMIT;
  for (var ri = 0; ri < EXTENSION_MODEL_INPUT_LIMIT_RULES.length; ri++) {
    var rule = EXTENSION_MODEL_INPUT_LIMIT_RULES[ri];
    for (var ti = 0; ti < rule.tokens.length; ti++) {
      if (lower.indexOf(rule.tokens[ti]) !== -1) {
        return rule.limit;
      }
    }
  }
  if (!_loggedUnknownModelFallbacks[lower]) {
    _loggedUnknownModelFallbacks[lower] = true;
    console.warn('[CONTEXT] Model "' + modelName + '" not in context-limit table; using conservative 32K window (32768). Set config.contextLength or num_ctx to override.');
  }
  return CONSERVATIVE_UNKNOWN_MODEL_LIMIT;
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
