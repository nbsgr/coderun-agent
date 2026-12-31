import * as limits from '../../../UI/manager/models/contextLimits.js';
// tokenEstimator.js
// Estimates prompt tokens, calibrates against actual provider counts, and resolves model context limits.
// Pure functions, traditional function declarations only.

import * as mediaCost from '../../context/compaction/budget/mediaCost.js';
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
    imageTokenEstimate += mediaCost.mediaTokens(msg, projected.contentImageCount);
    sanitizedMessages.push(wireMsg);
  }
  var msgsChars = JSON.stringify(sanitizedMessages).length;
  var toolsChars = Array.isArray(toolDefinitions) && toolDefinitions.length ? JSON.stringify(toolDefinitions).length : 0;
  // Use 3.8 chars/token for repetitive JSON tool schemas and conservative 2.6 chars/token for wire messages.
  return Math.ceil(msgsChars / 2.6) + schemaTokens(toolsChars) + imageTokenEstimate;
}

export function schemaTokens(length) {
  return Math.ceil(length / 3.8);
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
    modelInputLimit: budget.window,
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
    cachedTokens: usageObj && usageObj.cache_reported !== false ? (usageObj.cached_input_tokens ?? usageObj.cached_tokens) : undefined,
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
  if (Number.isSafeInteger(Number(configured)) && Number(configured) > 1) {
    return Number(configured);
  }
  var lower = String(modelName || '').toLowerCase().trim();
  if (!lower) return DEFAULT_UNSPECIFIED_INPUT_LIMIT;
  var known = limits.familyLimit(lower);
  if (known) return known;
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
