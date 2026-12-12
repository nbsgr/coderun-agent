// ==========================================
// WIRE COMPACTION MARKER & CONTENT PRESERVATION GUARD
// Prevents compacted wire snippets/stubs from overwriting lossless stored/UI history
// ==========================================

var CHARS_TRIMMED_MARKER_RE = /\[\.\.\.\s*[\d,]+\s+chars?\s+trimmed(?:\s*\([^)]+\))?\s*\.\.\.\]/i;
var TOOL_STATUS_STUB_RE = /^(?:✅|❌)\s+.+\s+(?:successfully|failed)\.?$/i;

// Detect whether text is a lossy compacted wire projection marker or recall stub
export function isCompactedWireText(text) {
  var str = typeof text === 'string' ? text.trim() : '';
  if (!str) return false;
  if (str.indexOf('[... Tool output trimmed pre-flight') !== -1) return true;
  if (str.indexOf('[emergency_capped] ') === 0) return true;
  if (str.indexOf('recall_tool_result(seq=') === 0 || str.indexOf('recall_tool_result ok (') === 0) return true;
  if (str.indexOf('re-run read_file_lines or recall_tool_result(seq=') !== -1) return true;
  if (str.indexOf('[Earlier steps in this task (seq ') === 0) return true;
  if (CHARS_TRIMMED_MARKER_RE.test(str)) return true;
  if (TOOL_STATUS_STUB_RE.test(str)) return true;
  return false;
}

// Detect synthetic Stage 4 fold-group entries or historical compaction stubs that must stay off stored history
export function isCompactedFoldOrStubMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg._isHistoricalCompactedStub || msg._isCompactedFoldGroup) return true;
  var str = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (!str) return false;
  if (str.indexOf('[Earlier steps in this task (') === 0) return true;
  return false;
}

// Detect Stage 6 emergency-shrunk tool_calls arguments ({ "_omitted_chars": ... })
export function hasTrimmedToolCallArgs(msg) {
  if (!msg || !Array.isArray(msg.tool_calls)) return false;
  for (var i = 0; i < msg.tool_calls.length; i++) {
    var tc = msg.tool_calls[i];
    var rawArgs = tc && tc.function ? tc.function.arguments : (tc && tc.arguments);
    if (typeof rawArgs === 'string' && rawArgs.indexOf('"_omitted_chars"') !== -1) {
      return true;
    }
  }
  return false;
}

// Preserve full stored/UI assistant narration, thinking, and tool_calls over compacted wire projections
export function mergePreservedAssistantMessage(existingMsg, incomingMsg, wireToOrig, isCompactedView) {
  var updated = Object.assign({}, incomingMsg);
  if (!existingMsg || typeof existingMsg !== 'object') {
    return updated;
  }

  // Keep canonical un-trimmed tool_calls when wire IDs were remapped or Stage 6 trimmed arguments
  if (Array.isArray(existingMsg.tool_calls) && existingMsg.tool_calls.length > 0) {
    var incomingRemapped = false;
    if (wireToOrig && Array.isArray(incomingMsg.tool_calls)) {
      for (var ti = 0; ti < incomingMsg.tool_calls.length; ti++) {
        var tcId = incomingMsg.tool_calls[ti] && incomingMsg.tool_calls[ti].id;
        if (tcId && wireToOrig[tcId]) {
          incomingRemapped = true;
          break;
        }
      }
    }
    if (!Array.isArray(updated.tool_calls) || updated.tool_calls.length === 0 || incomingRemapped || hasTrimmedToolCallArgs(incomingMsg) || existingMsg.tool_calls.length > updated.tool_calls.length) {
      updated.tool_calls = existingMsg.tool_calls.slice();
    }
  }

  // Preserve full assistant content whenever existing content is richer/un-trimmed and incoming is empty or compacted
  var existingText = typeof existingMsg.content === 'string' ? existingMsg.content : '';
  var incomingText = typeof updated.content === 'string' ? updated.content : '';
  var existingIsUncompacted = Boolean(existingText.trim() && !isCompactedWireText(existingText));
  var incomingIsCompacted = Boolean(
    isCompactedWireText(incomingText) ||
    (isCompactedView && existingIsUncompacted && incomingText.length < existingText.length)
  );
  if (existingIsUncompacted && (!incomingText || incomingText === '(No response)' || incomingIsCompacted)) {
    updated.content = existingText;
  }

  if (!updated.thinking && existingMsg.thinking) updated.thinking = existingMsg.thinking;
  if (!updated.reasoning_content && existingMsg.reasoning_content) updated.reasoning_content = existingMsg.reasoning_content;
  if (!updated.thought && existingMsg.thought) updated.thought = existingMsg.thought;
  if (!updated.reasoning && existingMsg.reasoning) updated.reasoning = existingMsg.reasoning;
  if (!updated.thinkingKey && existingMsg.thinkingKey) updated.thinkingKey = existingMsg.thinkingKey;
  if (!updated.media && existingMsg.media) updated.media = Object.assign({}, existingMsg.media);
  if (!updated.mediaList && Array.isArray(existingMsg.mediaList)) updated.mediaList = existingMsg.mediaList.slice();
  if (typeof existingMsg.seq === 'number' && Number.isFinite(existingMsg.seq) && typeof updated.seq !== 'number') {
    updated.seq = existingMsg.seq;
  }
  if (!updated.msgId && existingMsg.msgId) {
    updated.msgId = existingMsg.msgId;
  }
  if (!updated.model && existingMsg.model) updated.model = existingMsg.model;
  if (!updated.provider && existingMsg.provider) updated.provider = existingMsg.provider;
  if (!updated.timestamp && existingMsg.timestamp) updated.timestamp = existingMsg.timestamp;
  updated.kind = existingMsg.kind || updated.kind || 'assistant';
  return updated;
}
