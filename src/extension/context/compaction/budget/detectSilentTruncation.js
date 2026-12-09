// ==========================================
// CACHE-IMMUNE CALIBRATION & TRUNCATION DETECTOR
// ==========================================

var ROUND_CONTEXT_BOUNDARIES = [4096, 8192, 16384, 32768, 65536, 131072];

// Compute median of numeric sample array cleanly without mutating caller list
function computeMedian(values) {
  if (!Array.isArray(values) || values.length === 0) return 1.0;
  var sorted = values.slice().sort(function cmpNum(a, b) { return a - b; });
  var mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// Check whether reported prompt count sits within 2% of a common round local server limit
function isNearRoundBoundary(tokens) {
  for (var i = 0; i < ROUND_CONTEXT_BOUNDARIES.length; i++) {
    var b = ROUND_CONTEXT_BOUNDARIES[i];
    if (Math.abs(tokens - b) <= b * 0.025) {
      return true;
    }
  }
  return false;
}

// Update calibration state and detect silent prompt truncation while ignoring cache-hit drops
export function evaluateUsageAndTruncation(calibrationState, observation) {
  var st = calibrationState && typeof calibrationState === 'object' ? calibrationState : {
    ratios: [],
    medianRatio: 1.0,
    lastReportedPromptTokens: 0,
    lastRawEstimateTokens: 0,
    consecutivePlateauCount: 0,
    lastPlateauTokens: 0,
    possibleSilentTruncation: false
  };
  var obs = observation || {};
  var rawEst = Math.max(0, Number(obs.rawEstimateTokens) || 0);
  var reportedPrompt = Math.max(0, Number(obs.reportedPromptTokens) || 0);
  var reportedCached = Math.max(0, Number(obs.cachedTokens) || 0);
  var caps = obs.providerCaps || {};

  if (reportedPrompt <= 0 || rawEst <= 0) {
    return { state: st, isCacheHit: false, ratioUpdated: false, possibleSilentTruncation: false };
  }

  // Reconstruct effective total prompt tokens when provider omits cached tokens from prompt_tokens
  var effectiveTotalPrompt = reportedPrompt;
  var providerOmittedCacheCount = (caps.usageIncludesCachedTokens === false && reportedCached > 0 && reportedPrompt < rawEst * 0.9);
  if (providerOmittedCacheCount) {
    effectiveTotalPrompt = reportedPrompt + reportedCached;
  }

  // Recognize suspected cache hits either by provider cache report or matching wire prefix with lower reported tokens
  var droppedVsPrev = st.lastReportedPromptTokens > 0 && reportedPrompt < st.lastReportedPromptTokens * 0.9;
  var prefixMatchedCacheDrop = Boolean(obs.wireSharesPrevPrefix && droppedVsPrev);
  var isSuspectedCacheHit = Boolean((caps.usageIncludesCachedTokens === false && reportedCached > 0) || prefixMatchedCacheDrop);

  // Skip calibration median update on suspected cache hits so estimator ratio never drifts downward
  var ratioUpdated = false;
  if (!isSuspectedCacheHit) {
    var rawRatio = effectiveTotalPrompt / rawEst;
    if (Number.isFinite(rawRatio) && rawRatio > 0.1 && rawRatio < 3.0) {
      st.ratios = (st.ratios || []).concat([rawRatio]).slice(-12);
      st.medianRatio = computeMedian(st.ratios);
      ratioUpdated = true;
    }
  }

  // Check plateau near a round context boundary across >= 3 observations within 2% while rawEst rises
  var plateauFired = false;
  if (!isSuspectedCacheHit && rawEst > st.lastRawEstimateTokens * 1.03 && st.lastRawEstimateTokens > 0) {
    var withinTwoPctOfLast = st.lastPlateauTokens > 0
      ? (Math.abs(effectiveTotalPrompt - st.lastPlateauTokens) <= st.lastPlateauTokens * 0.02)
      : (Math.abs(effectiveTotalPrompt - st.lastReportedPromptTokens) <= st.lastReportedPromptTokens * 0.02);

    if (withinTwoPctOfLast && (isNearRoundBoundary(effectiveTotalPrompt) || (rawEst / Math.max(1, effectiveTotalPrompt)) > (1.3 / Math.max(0.5, st.medianRatio)))) {
      st.consecutivePlateauCount = (st.consecutivePlateauCount || 0) + 1;
      st.lastPlateauTokens = st.lastPlateauTokens || effectiveTotalPrompt;
      if (st.consecutivePlateauCount >= 3) {
        plateauFired = true;
      }
    } else {
      st.consecutivePlateauCount = 0;
      st.lastPlateauTokens = 0;
    }
  } else if (isSuspectedCacheHit) {
    st.consecutivePlateauCount = 0;
    st.lastPlateauTokens = 0;
  }

  st.lastReportedPromptTokens = reportedPrompt;
  st.lastRawEstimateTokens = Math.max(st.lastRawEstimateTokens || 0, rawEst);
  st.possibleSilentTruncation = plateauFired;

  return {
    state: st,
    effectiveTotalPromptTokens: effectiveTotalPrompt,
    isCacheHit: isSuspectedCacheHit,
    ratioUpdated: ratioUpdated,
    medianRatio: st.medianRatio,
    possibleSilentTruncation: plateauFired
  };
}
