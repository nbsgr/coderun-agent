// ==========================================
// PROTECT CANONICAL PROVIDER RECORDS
// ==========================================
import * as ut from 'node:util';

// A partial webview patch cannot retract a provider value already received.
export function validateMessageMutation(previous, patch, allowEdit) {
  if (previous.role === 'tool') {
    // Sequence numbers alone never establish execution identity.
    for (var identity of ['tool_call_id', 'tool_name']) {
      if (previous[identity] && patch[identity] && previous[identity] !== patch[identity]) return 'conflicting_' + identity;
    }
    var toolId = patch.tool_call_id || previous.tool_call_id;
    if (toolId && patch.result?.toolCallId && patch.result.toolCallId !== toolId) return 'conflicting_result_id';
    if (previous.rawResult != null && patch.rawResult != null &&
        !ut.isDeepStrictEqual(previous.rawResult, patch.rawResult)) return 'conflicting_raw_result';
    var status = previous.result?.status;
    if (status && !['pending', 'running', 'interrupted'].includes(status) &&
        ['pending', 'running'].includes(patch.result?.status)) return 'tool_status_regression';
    if (!['pending', 'running', 'interrupted'].includes(status)) {
      for (var field of ['content', 'output', 'stdout', 'stderr', 'diff', 'screenshot']) {
        var original = previous.result?.[field];
        var replacement = patch.result?.[field];
        if (typeof original === 'string' && typeof replacement === 'string' &&
            replacement && replacement.length < original.length && original.startsWith(replacement)) return 'shortened_tool_' + field;
      }
    }
    return '';
  }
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
