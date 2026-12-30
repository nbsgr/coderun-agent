// ==========================================
// SELECT STRATEGY FROM USER CHOICE AND OBSERVED MODEL BEHAVIOR
// ==========================================
import * as te from '../../manager/agent/tokenEstimator.js';
import * as mb from '../../repository/settings/modelBehaviorStore.js';

export function configure(config) {
  var selected = config.agentProfile;
  if (selected && selected !== 'automatic') {
    config.resolvedProfile = selected;
    return;
  }
  var limit = te.resolveUnifiedCompactionBudget(config, { suppressWarning: true }).availableInputBudget;
  config.resolvedProfile = limit <= 8192 || mb.score(config) >= 2 ? 'lightweight' : 'balanced';
}

export function observe(config, success, output) {
  if (!config || (config.agentProfile && config.agentProfile !== 'automatic')) return;
  if (success) mb.adjust(config, -1);
  else if (/missing required argument|invalid (?:tool|argument|value|parameter)|malformed JSON arguments|tool not found|unknown tool|duplicate suppressed/i.test(String(output).slice(0, 500))) mb.adjust(config, 1);
  if (mb.score(config) >= 2) config.resolvedProfile = 'lightweight';
}
