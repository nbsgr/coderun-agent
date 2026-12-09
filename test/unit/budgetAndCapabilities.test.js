// ==========================================
// PR B2: CAPS, BUDGET, OLLAMA & CALIBRATION TESTS
// ==========================================

import * as assert from 'assert';
import { PROVIDERS } from '../../src/extension/agents/config/constants.js';
import * as pct from '../../src/extension/providers/capabilities/providerCapsTable.js';
import * as cc from '../../src/extension/context/compaction/config/compactionConstants.js';
import * as rmb from '../../src/extension/context/compaction/budget/resolveModelBudget.js';
import * as rocl from '../../src/extension/context/compaction/budget/resolveOllamaContextLimit.js';
import * as vbs from '../../src/extension/context/compaction/budget/validateBudgetSanity.js';
import * as dst from '../../src/extension/context/compaction/budget/detectSilentTruncation.js';
import * as te from '../../src/extension/manager/agent/tokenEstimator.js';

// Verify unified providerCapsTable covers every known provider and safe conservative defaults (U2)
function verifyProviderCapsTable() {
  var keys = Object.keys(PROVIDERS);
  for (var i = 0; i < keys.length; i++) {
    var pName = PROVIDERS[keys[i]];
    assert.ok(Object.prototype.hasOwnProperty.call(pct.KNOWN_PROVIDER_CAPS, pName), 'Provider missing from KNOWN_PROVIDER_CAPS: ' + pName);
  }

  var unknownCaps = pct.resolveProviderCapabilities('compatible:my-local-vllm', 'custom-model');
  assert.deepStrictEqual(unknownCaps, pct.CONSERVATIVE_PROVIDER_CAPS, 'Unknown/compatible servers use conservative defaults');
  assert.strictEqual(unknownCaps.requiresAlternation, true);
  assert.strictEqual(unknownCaps.toolCallIdPattern, 'strict9');
  assert.strictEqual(unknownCaps.usageIncludesCachedTokens, false);
  assert.strictEqual(unknownCaps.requiresActiveChainReasoning, true);

  var mistralCaps = pct.resolveProviderCapabilities('openrouter', 'mistral-large-latest');
  assert.strictEqual(mistralCaps.toolCallIdPattern, 'strict9');
  assert.strictEqual(mistralCaps.requiresAlternation, true);
}

// Verify compactionConstants values and one-time TRACE logging (R6)
function verifyCompactionConstants() {
  var C = cc.COMPACTION_CONSTANTS;
  assert.strictEqual(C.TRIGGER, 0.80);
  assert.strictEqual(C.EMERGENCY_IN_LOOP_TRIGGER, 0.92);
  assert.strictEqual(C.TARGET, 0.50);
  assert.strictEqual(C.PROTECTED_TAIL_MAX_PCT, 0.20);
  assert.strictEqual(C.FIRST_PROMPT_CAP, 2000);
  assert.strictEqual(C.LEDGER_MAX_PCT, 0.06);
  assert.strictEqual(cc.logCompactionPolicyOnce(), true, 'First call logs policy once');
  assert.strictEqual(cc.logCompactionPolicyOnce(), false, 'Subsequent call is no-op');
}

// Verify scaled reserves (8K/32K/128K), sent max_tokens clamping, Rule 2, and 25%/35% fixed-tax warnings (S3, S4, T5)
function verifyScaledBudgetsAndSanity() {
  var b8k = rmb.resolveModelBudget({ window: 8192, modelName: 'qwen3.5:0.8b' });
  assert.ok(b8k.effectiveInputLimit >= 1024, '8K effectiveInputLimit never below 1024');
  assert.ok(vbs.validateBudgetSanity(b8k, 1200, 300).rule2Ok, '8K headroom exceeds inlineCapTokens');

  var b32kStd = rmb.resolveModelBudget({ window: 32768, modelName: 'llama3.1:8b' });
  assert.strictEqual(b32kStd.reserve, Math.floor(0.15 * 32768));
  var san32 = vbs.validateBudgetSanity(b32kStd, Math.floor(b32kStd.effectiveInputLimit * 0.30), 400, [{ name: 'mcp_tools', tokens: 4500 }]);
  assert.strictEqual(san32.rule2Ok, true, '32K local budget passes sanity Rule 2');
  assert.strictEqual(san32.taxSeverity, 'warn', '30% fixed tax emits compaction-limited warning');
  assert.ok(san32.warnings.some(function hasLimitWarn(w) { return w.message.indexOf('compaction will be limited') !== -1 && w.message.indexOf('mcp_tools') !== -1; }));

  var san36 = vbs.validateBudgetSanity(b32kStd, Math.floor(b32kStd.effectiveInputLimit * 0.36), 400, [{ name: 'system_prompt', tokens: 9000 }]);
  assert.strictEqual(san36.taxSeverity, 'critical', '36% fixed tax flags target likely unreachable');
  assert.ok(san36.warnings.some(function hasCritWarn(w) { return w.message.indexOf('target likely unreachable') !== -1; }));

  var b32kReason = rmb.resolveModelBudget({ window: 32768, modelName: 'deepseek-r1' });
  assert.strictEqual(b32kReason.reserve, Math.floor(0.20 * 32768));

  var b128k = rmb.resolveModelBudget({ window: 131072, modelName: 'gpt-4o' });
  assert.strictEqual(b128k.reserve, 16384);

  // Oversized explicit max_tokens (> 35% of window) must clamp BOTH reserve and outbound config (T5)
  var reqBundle = te.resolveEffectiveRequestConfigAndBudget({
    provider: 'openai',
    model: 'gpt-4',
    maxTokens: 20000
  }, 32768);
  assert.strictEqual(reqBundle.budget.maxTokensClamped, true);
  assert.strictEqual(reqBundle.budget.clampedMaxTokens, Math.floor(0.35 * 32768));
  assert.strictEqual(reqBundle.configToSend.maxTokens, Math.floor(0.35 * 32768), 'Clamped maxTokens propagated to outbound config');
}

// Verify Ollama /api/ps runtime extraction and fallback (R10)
function verifyOllamaContextResolution() {
  var samplePs = { models: [{ name: 'qwen3.5:0.8b', model: 'qwen3.5:0.8b', context_length: 8192 }] };
  var psRes = rocl.resolveOllamaContextLimit({ provider: 'ollama', model: 'qwen3.5:0.8b' }, samplePs);
  assert.strictEqual(psRes.window, 8192);
  assert.strictEqual(psRes.source, 'ollama_api_ps');
  assert.strictEqual(psRes.unknownLocalContext, false);

  var unsetCompat = rocl.resolveOllamaContextLimit({ provider: 'ollama', model: 'unloaded:latest' }, { models: [] });
  assert.strictEqual(unsetCompat.window, 8192);
  assert.strictEqual(unsetCompat.unknownLocalContext, true);

  var nativeDecl = rocl.resolveOllamaContextLimit({ provider: 'ollama', ollamaApiMode: 'native', ollamaNumCtx: 16384, model: 'qwen3.5:2b' }, null);
  assert.strictEqual(nativeDecl.window, 16384);
  assert.strictEqual(nativeDecl.numCtxToSend, 16384);
}

// Verify calibration median ignores cache-hit drops and truncation detector needs >= 3 plateaus (R4, S5)
function verifyCacheImmuneCalibrationAndTruncation() {
  var st = null;
  // Baseline non-cached call: actual 1000 vs raw 1000 -> median 1.0
  var r1 = dst.evaluateUsageAndTruncation(st, { rawEstimateTokens: 1000, reportedPromptTokens: 1000, providerCaps: { usageIncludesCachedTokens: false } });
  st = r1.state;
  assert.strictEqual(st.medianRatio, 1.0);

  // Simulated cache hit via prefix match + dropped reported tokens -> median must NOT drift!
  var rCache = dst.evaluateUsageAndTruncation(st, {
    rawEstimateTokens: 1200,
    reportedPromptTokens: 300,
    wireSharesPrevPrefix: true,
    providerCaps: { usageIncludesCachedTokens: true }
  });
  assert.strictEqual(rCache.isCacheHit, true);
  assert.strictEqual(rCache.ratioUpdated, false);
  assert.strictEqual(st.medianRatio, 1.0, 'Cache hit must leave calibration median unchanged (S5)');
  assert.strictEqual(rCache.possibleSilentTruncation, false);

  // Silent truncation near 8192 round boundary across >= 3 observations within 2% while raw estimate grows
  var pState = null;
  pState = dst.evaluateUsageAndTruncation(pState, { rawEstimateTokens: 8100, reportedPromptTokens: 8192 }).state;
  var p2 = dst.evaluateUsageAndTruncation(pState, { rawEstimateTokens: 9000, reportedPromptTokens: 8190 });
  assert.strictEqual(p2.possibleSilentTruncation, false, 'Single plateau observation must not fire yet');
  var p3 = dst.evaluateUsageAndTruncation(p2.state, { rawEstimateTokens: 10200, reportedPromptTokens: 8188 });
  assert.strictEqual(p3.possibleSilentTruncation, false, 'Two plateau observations wait for third');
  var p4 = dst.evaluateUsageAndTruncation(p3.state, { rawEstimateTokens: 11500, reportedPromptTokens: 8192 });
  assert.strictEqual(p4.possibleSilentTruncation, true, 'Three consecutive plateau observations within 2% fire silent truncation');
}

export async function runBudgetAndCapabilitiesTests() {
  verifyProviderCapsTable();
  verifyCompactionConstants();
  verifyScaledBudgetsAndSanity();
  verifyOllamaContextResolution();
  verifyCacheImmuneCalibrationAndTruncation();
  console.log('✓ PR B2 Passed: ProviderCaps table, constants, scaled reserves + sent max_tokens clamp, Ollama /api/ps, and cache-immune calibration verified.');
}
