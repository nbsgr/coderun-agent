// ==========================================
// CONVERSATION STORE TOOL RECORD PRESERVER
// ==========================================

// Detect compacted wire summaries, trimming markers, or stubs across assistant and tool records
function isCompactedWireOutputText(text) {
  var str = typeof text === 'string' ? text.trim() : '';
  if (!str) return false;
  if (str.indexOf('[... Tool output trimmed pre-flight') !== -1) return true;
  if (str.indexOf('[emergency_capped] ') === 0) return true;
  if (str.indexOf('recall_tool_result(seq=') === 0 || str.indexOf('recall_tool_result ok (') === 0) return true;
  if (str.indexOf('re-run read_file_lines or recall_tool_result(seq=') !== -1) return true;
  if (str.indexOf('[Earlier steps in this task (') === 0) return true;
  if (/\[\.\.\.\s*[\d,]+\s+chars?\s+trimmed(?:\s*\([^)]+\))?\s*\.\.\.\]/i.test(str)) return true;
  if (/^(?:✅|❌)\s+.+\s+(?:successfully|failed)\.?$/i.test(str)) return true;
  return false;
}

// Detect Stage 6 emergency-trimmed tool_calls arguments so full stored UI args stay intact
function hasTrimmedToolCallArgs(msg) {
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

// Preserve rich tool outputs, diff snapshots, permissions, and media across history batch merges
export function preserveExistingToolFields(nextMsg, existingMsg) {
  if (!nextMsg || !existingMsg || nextMsg.role !== 'tool') return nextMsg;

  if (!nextMsg.tool_name && existingMsg.tool_name) {
    nextMsg.tool_name = existingMsg.tool_name;
  }
  if (!nextMsg.result && existingMsg.result) {
    nextMsg.result = Object.assign({}, existingMsg.result);
  }
  if (!nextMsg.media && existingMsg.media) {
    nextMsg.media = Object.assign({}, existingMsg.media);
  }
  if (!nextMsg.mediaList && Array.isArray(existingMsg.mediaList)) {
    nextMsg.mediaList = existingMsg.mediaList.slice();
  }

  var existingRich = typeof existingMsg.content === 'string' &&
    existingMsg.content.length > 0 &&
    !isCompactedWireOutputText(existingMsg.content);
  if (existingRich && (nextMsg._isHistoricalCompactedStub || isCompactedWireOutputText(nextMsg.content) || !nextMsg.content)) {
    nextMsg.content = existingMsg.content;
  }
  delete nextMsg._isHistoricalCompactedStub;
  return nextMsg;
}

// Preserve full stored UI assistant narration and tool_calls over Stage 3/6 compacted wire payloads
export function preserveExistingAssistantFields(nextMsg, existingMsg) {
  if (!nextMsg || !existingMsg || nextMsg.role !== 'assistant') return nextMsg;
  var existingText = typeof existingMsg.content === 'string' ? existingMsg.content : '';
  var incomingText = typeof nextMsg.content === 'string' ? nextMsg.content : '';
  var existingRich = Boolean(existingText.trim() && !isCompactedWireOutputText(existingText));
  if (existingRich && (!incomingText || incomingText === '(No response)' || isCompactedWireOutputText(incomingText))) {
    nextMsg.content = existingText;
  }
  if (Array.isArray(existingMsg.tool_calls) && existingMsg.tool_calls.length > 0) {
    if (!Array.isArray(nextMsg.tool_calls) || nextMsg.tool_calls.length === 0 || hasTrimmedToolCallArgs(nextMsg) || existingMsg.tool_calls.length > nextMsg.tool_calls.length) {
      nextMsg.tool_calls = existingMsg.tool_calls.slice();
    }
  }
  if (!nextMsg.thinking && existingMsg.thinking) nextMsg.thinking = existingMsg.thinking;
  if (!nextMsg.reasoning_content && existingMsg.reasoning_content) nextMsg.reasoning_content = existingMsg.reasoning_content;
  if (!nextMsg.thought && existingMsg.thought) nextMsg.thought = existingMsg.thought;
  if (!nextMsg.reasoning && existingMsg.reasoning) nextMsg.reasoning = existingMsg.reasoning;
  if (!nextMsg.thinkingKey && existingMsg.thinkingKey) nextMsg.thinkingKey = existingMsg.thinkingKey;
  return nextMsg;
}
