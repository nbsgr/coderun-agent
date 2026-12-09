// ==========================================
// CONVERSATION STORE TOOL RECORD PRESERVER
// ==========================================

// Detect compacted or pre-flight trimmed tool text so full stored UI outputs stay intact
function isCompactedToolOutputText(text) {
  var str = typeof text === 'string' ? text.trim() : '';
  if (!str) return false;
  if (str.indexOf('[... Tool output trimmed pre-flight') !== -1) return true;
  if (/^(?:✅|❌)\s+.+\s+(?:successfully|failed)\.?$/i.test(str)) return true;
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
    !isCompactedToolOutputText(existingMsg.content);
  if (existingRich && (nextMsg._isHistoricalCompactedStub || isCompactedToolOutputText(nextMsg.content) || !nextMsg.content)) {
    nextMsg.content = existingMsg.content;
  }
  delete nextMsg._isHistoricalCompactedStub;
  return nextMsg;
}
