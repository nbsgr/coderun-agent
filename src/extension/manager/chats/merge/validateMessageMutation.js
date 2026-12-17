// ==========================================
// PROTECT CANONICAL PROVIDER RECORDS
// ==========================================
import * as pe from './protectEvidence.js';
import * as ut from 'node:util';

// A partial webview patch cannot retract a provider value already received.
export function validateMessageMutation(previous, patch, allowEdit) {
  if (patch.role && previous.role !== patch.role) return 'conflicting_role';
  if (previous.contentVersions && Object.hasOwn(patch, 'contentVersions') &&
      !ut.isDeepStrictEqual(previous.contentVersions, patch.contentVersions)) return 'protected_versions';
  if (previous.role === 'user' && !allowEdit && Object.hasOwn(patch, 'content') &&
      !ut.isDeepStrictEqual(previous.content, patch.content)) return 'protected_prompt';
  if (previous.role === 'tool') {
    // Explicit nulls must never remove a verified execution.
    if (previous.executionArguments != null && Object.hasOwn(patch, 'executionArguments') &&
        !ut.isDeepStrictEqual(previous.executionArguments, patch.executionArguments)) return 'conflicting_arguments';
    // Sequence numbers alone never establish execution identity.
    for (var identity of ['tool_call_id', 'tool_name']) {
      if (previous[identity] && Object.hasOwn(patch, identity) && previous[identity] !== patch[identity]) return 'conflicting_' + identity;
    }
    var toolId = patch.tool_call_id || previous.tool_call_id;
    if (toolId && patch.result?.toolCallId && patch.result.toolCallId !== toolId) return 'conflicting_result_id';
    if (previous.rawResult != null && Object.hasOwn(patch, 'rawResult') &&
        !ut.isDeepStrictEqual(previous.rawResult, patch.rawResult)) return 'conflicting_raw_result';
    var status = previous.result?.status;
    // A host execution may have only display content in older histories.
    if (previous.content != null && previous.content !== '' && Object.hasOwn(patch, 'content') &&
        !ut.isDeepStrictEqual(previous.content, patch.content) &&
        (previous.rawResult != null || !['pending', 'running', 'waiting', 'waiting_for_input', 'submitted_to_terminal'].includes(status))) {
      return 'protected_tool_content';
    }
    if (status && !['pending', 'running', 'interrupted'].includes(status) &&
        ['pending', 'running'].includes(patch.result?.status)) return 'tool_status_regression';
    if (!['pending', 'running', 'interrupted'].includes(status)) {
      for (var field of ['content', 'output', 'stdout', 'stderr', 'diff', 'screenshot', 'message']) {
        var original = previous.result?.[field];
        var replacement = patch.result?.[field];
        if (original && patch.result && Object.hasOwn(patch.result, field) &&
            (replacement == null || replacement === '')) return 'empty_tool_' + field;
        if (typeof original === 'string' && typeof replacement === 'string' &&
            replacement && replacement.length < original.length && original.startsWith(replacement)) return 'shortened_tool_' + field;
      }
    }
  }
  // Give identity and lifecycle conflicts priority over nested field diagnostics.
  var loss = pe.protectEvidence(previous, patch);
  if (loss) return loss;
  if (previous.role !== 'assistant') return '';
  for (var key of ['content', 'thinking', 'reasoning_content', 'reasoning', 'thought',
    'thinkingKey', 'thoughtSignature', 'signatures', 'tool_calls']) {
    var before = previous[key];
    if (before == null || before === '' || !Object.hasOwn(patch, key)) continue;
    var after = patch[key];
    if (ut.isDeepStrictEqual(before, after)) continue;
    if (allowEdit && key === 'content' && typeof after === 'string') continue;
    if (typeof before === 'string' && typeof after === 'string' &&
        ['content', 'thinking', 'reasoning_content', 'reasoning', 'thought'].includes(key) &&
        after.startsWith(before) && previous.status !== 'completed') continue;
    if (key === 'signatures' && after && typeof after === 'object') {
      var preserved = true;
      for (var block of Object.keys(before)) {
        if (before[block] !== after[block]) preserved = false;
      }
      if (preserved) continue;
    }
    return 'protected_' + key;
  }
  return '';
}
