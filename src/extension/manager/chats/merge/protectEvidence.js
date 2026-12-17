// ==========================================
// PROTECT STRUCTURED EVIDENCE DURING WEBVIEW UPDATES
// ==========================================
import * as ut from 'node:util';

// Omitted fields inherit host values. Nested replacements must retain all existing evidence.
export function protectEvidence(previous, patch) {
  for (var key of ['image', 'images', 'attachments', 'media', 'childTurns', 'permissions', 'permissionHistory', 'diffs', 'screenshots']) {
    if (Object.hasOwn(patch, key) && !retains(previous[key], patch[key])) return 'protected_' + key;
  }
  if (previous.role !== 'tool' || !previous.result || !Object.hasOwn(patch, 'result')) return '';
  var result = patch.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return 'protected_result';
  var pending = ['pending', 'running', 'interrupted', 'waiting', 'waiting_for_input', 'submitted_to_terminal'].includes(previous.result.status);
  for (var field of Object.keys(result)) {
    if (pending && ['status', 'success', 'message', 'outcomeStatus'].includes(field)) continue;
    if (!retains(previous.result[field], result[field])) return 'protected_result_' + field;
  }
  return '';
}

function retains(before, after) {
  if (before == null || before === '' || ut.isDeepStrictEqual(before, after)) return true;
  if (typeof before !== 'object' || !after || typeof after !== 'object' || Array.isArray(before) !== Array.isArray(after)) return false;
  for (var key of Object.keys(before)) {
    if (!Object.hasOwn(after, key) || !retains(before[key], after[key])) return false;
  }
  return true;
}
