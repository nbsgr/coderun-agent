// ==========================================
// SCALED MODEL BUDGET & REPLY RESERVE RESOLVER
// ==========================================

import * as cc from '../config/compactionConstants.js';

// Detect whether model or session emits reasoning/thinking tokens needing higher output headroom
function isReasoningCapableModel(modelName, opts) {
  if (opts && opts.observedReasoning) return true;
  var lower = String(modelName || '').toLowerCase();
  var patterns = ['deepseek-r', 'deepseek-reasoner', 'o1', 'o3', 'o4', 'qwen3', 'thinking', 'gemini-2.5', 'gemini-3', 'gpt-5', 'gpt-6', 'r1'];
  for (var i = 0; i < patterns.length; i++) {
    if (lower.indexOf(patterns[i]) !== -1) return true;
  }
  return false;
}

// Compute scaled reply reserve, clamped max_tokens for outbound payloads, effectiveInputLimit, and trigger/target/inline caps
export function resolveModelBudget(opts) {
  var o = opts || {};
  var C = cc.COMPACTION_CONSTANTS;
  var baseWindow = Number(o.window) || 65536;
  var learnedCap = Number(o.learnedCap) || 0;
  var windowTokens = (learnedCap > 0) ? Math.min(baseWindow, learnedCap) : baseWindow;
  if (!Number.isFinite(windowTokens) || windowTokens < 2) {
    windowTokens = 8192;
  }

  var isReasoning = isReasoningCapableModel(o.modelName, o);
  var defaultReserve = isReasoning
    ? Math.min(32768, Math.max(4096, Math.floor(0.20 * windowTokens)))
    : Math.min(16384, Math.max(2048, Math.floor(0.15 * windowTokens)));

  var maxAllowedExplicit = Math.floor(0.35 * windowTokens);
  var explicitMax = Math.floor(Number(o.configuredMaxTokens) || 0);
  var reserve = defaultReserve;
  var clampedMaxTokens = 0;
  var maxTokensClamped = false;
  var warning = '';

  if (explicitMax > 0) {
    if (explicitMax > maxAllowedExplicit) {
      clampedMaxTokens = Math.max(1, maxAllowedExplicit);
      reserve = clampedMaxTokens;
      maxTokensClamped = true;
      warning = '[COMPACTION] Configured max_tokens (' + explicitMax + ') exceeds 35% of window (' + windowTokens + '); clamped to ' + clampedMaxTokens + ' in both reserve and request.';
    } else {
      clampedMaxTokens = explicitMax;
      reserve = explicitMax;
    }
  }

  // Even small windows must leave room for both input and output.
  reserve = Math.min(reserve, Math.max(1, windowTokens - Math.min(1024, Math.floor(windowTokens / 2))));
  var ceiling = (Number(o.workingCeiling) > 0) ? Number(o.workingCeiling) : C.WORKING_CEILING_DEFAULT;
  if (o.tokenSaver && ceiling > 65536) {
    ceiling = 65536;
  }

  var unclippedInput = Math.max(1, windowTokens - reserve);
  var effectiveInputLimit = Math.max(1, Math.min(unclippedInput, ceiling));
  var triggerPct = (typeof o.triggerPct === 'number' && o.triggerPct > 0 && o.triggerPct < 1) ? o.triggerPct : C.TRIGGER;
  var targetPct = (typeof o.targetPct === 'number' && o.targetPct > 0 && o.targetPct < triggerPct) ? o.targetPct : C.TARGET;

  var triggerTokens = Math.floor(triggerPct * effectiveInputLimit);
  var targetTokens = Math.floor(targetPct * effectiveInputLimit);
  var inlineCapTokens = Math.min(8000, Math.floor(0.08 * effectiveInputLimit));

  return {
    window: windowTokens,
    reserve: reserve,
    isReasoning: isReasoning,
    clampedMaxTokens: clampedMaxTokens,
    maxTokensClamped: maxTokensClamped,
    workingCeiling: ceiling,
    effectiveInputLimit: effectiveInputLimit,
    triggerTokens: triggerTokens,
    targetTokens: targetTokens,
    inlineCapTokens: inlineCapTokens,
    warning: warning
  };
}
