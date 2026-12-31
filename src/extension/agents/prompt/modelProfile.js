// ==========================================
// SELECT STRATEGY FROM USER CHOICE AND OBSERVED MODEL BEHAVIOR
// ==========================================
import * as mb from '../../repository/settings/modelBehaviorStore.js';

export function configure(config) {
  if (config.agentProfile && config.agentProfile !== 'automatic') {
    config.resolvedProfile = config.agentProfile;
    return;
  }
  var reasons = [];
  for (var entry of mb.history(config)) {
    // Only adapt on recurring failures that still outnumber successes in this capability.
    if (entry.adapt ?? (entry.unresolved > 1 && entry.failures > entry.attempts - entry.failures)) reasons.push(entry.capability);
  }
  config.behaviorReasons = reasons;
  config.resolvedProfile = reasons.includes('tool syntax') || reasons.includes('batch syntax') ? 'lightweight' : 'balanced';
}

export function finishBatch(config, batch) {
  if (!config || !batch || !(batch.observed || batch.failed)) return;
  mb.record(config, 'batch syntax', Boolean(batch.failed));
  configure(config);
}

export function observe(config, success, output, tool, result, batch) {
  if (!config || (config.agentProfile && config.agentProfile !== 'automatic')) return;
  if (result?.denied || result?.rejected || result?.cancelled || result?.timedOut || result?.unknownOutcome || result?.stopped) return;
  var message = String(result?.message || result?.error || output || '');
  var edit = ['edit_file','patch_file'].includes(tool);
  if (success) {
    if (batch && typeof batch === 'object') batch.observed = true;
    else mb.record(config, 'tool syntax', false);
    if (edit) mb.record(config, 'patch matching', false);
  } else if (edit && /multiple fuzzy matches|old_string not found|ambiguous patch/i.test(message)) {
    mb.record(config, 'patch matching', true);
  } else if ((!tool || !result?.terminal && !tool.startsWith('mcp__') && !['run_terminal','terminal_input','check_terminal_state'].includes(tool)) &&
      /missing required argument|invalid (?:tool|argument|parameter)|malformed JSON arguments|tool not found|unknown tool/i.test(message)) {
    if (batch && typeof batch === 'object') { batch.failed = true; return; }
    mb.record(config, 'tool syntax', true);
  } else return;
  configure(config);
}
