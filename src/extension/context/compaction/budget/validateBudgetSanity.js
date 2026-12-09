// ==========================================
// BUDGET SANITY VALIDATOR
// ==========================================

// Format top schema/prompt contributors cleanly for actionable user warnings
function formatTopContributors(contributors) {
  if (!Array.isArray(contributors) || contributors.length === 0) return '';
  var sorted = contributors.slice().sort(function byTokensDesc(a, b) {
    return (b.tokens || 0) - (a.tokens || 0);
  });
  var parts = [];
  var limit = Math.min(3, sorted.length);
  for (var i = 0; i < limit; i++) {
    parts.push(sorted[i].name + ' (~' + (sorted[i].tokens || 0) + ' tok)');
  }
  return ' Top contributors: ' + parts.join(', ') + '.';
}

// Check hysteresis gap, token-to-token headroom above inline cap, and fixed-tax ratio thresholds (25% / 35%)
export function validateBudgetSanity(budget, fixedTaxTokens, estimatedPerIterationTokens, contributors) {
  var warnings = [];
  var limit = Math.max(1024, Number(budget && budget.effectiveInputLimit) || 8192);
  var trigger = Number(budget && budget.triggerTokens) || Math.floor(limit * 0.75);
  var target = Number(budget && budget.targetTokens) || Math.floor(limit * 0.50);
  var inlineCapTokens = Number(budget && budget.inlineCapTokens) || 0;
  var perIter = Math.max(250, Number(estimatedPerIterationTokens) || 1200);
  var fixedTokens = Math.max(0, Number(fixedTaxTokens) || 0);

  // Rule 1: hysteresis gap should absorb multiple iterations to protect KV cache stability
  var gapTokens = trigger - target;
  var rule1Ok = gapTokens >= (10 * perIter);
  if (!rule1Ok) {
    warnings.push({
      code: 'narrow_hysteresis_gap',
      severity: 'warn',
      message: '[COMPACTION] Compaction gap (' + gapTokens + ' tok) is smaller than 10x per-iteration growth (~' + (10 * perIter) + ' tok).'
    });
  }

  // Rule 2: headroom above trigger must strictly exceed scaled inlineCapTokens (token-to-token)
  var headroomTokens = limit - trigger;
  var rule2Ok = headroomTokens > inlineCapTokens;
  if (!rule2Ok) {
    warnings.push({
      code: 'insufficient_trigger_headroom',
      severity: 'critical',
      message: '[COMPACTION] Headroom above trigger (' + headroomTokens + ' tok) does not exceed inlineCapTokens (' + inlineCapTokens + ' tok).'
    });
  }

  // Rule 3: warn at 25% fixed tax ("compaction will be limited") and 35% ("target likely unreachable")
  var fixedRatio = fixedTokens / limit;
  var taxSeverity = 'ok';
  if (fixedRatio >= 0.35) {
    taxSeverity = 'critical';
    warnings.push({
      code: 'fixed_tax_unreachable',
      severity: 'critical',
      message: '[COMPACTION] Fixed tax (' + fixedTokens + ' tok, ' + Math.round(fixedRatio * 100) + '% of ' + limit + ') exceeds 35%; target likely unreachable.' + formatTopContributors(contributors)
    });
  } else if (fixedRatio >= 0.25) {
    taxSeverity = 'warn';
    warnings.push({
      code: 'fixed_tax_limited',
      severity: 'warn',
      message: '[COMPACTION] Fixed tax (' + fixedTokens + ' tok, ' + Math.round(fixedRatio * 100) + '% of ' + limit + ') exceeds 25%; compaction will be limited.' + formatTopContributors(contributors)
    });
  }

  return {
    ok: rule1Ok && rule2Ok && taxSeverity !== 'critical',
    rule1Ok: rule1Ok,
    rule2Ok: rule2Ok,
    fixedRatio: fixedRatio,
    taxSeverity: taxSeverity,
    warnings: warnings
  };
}
