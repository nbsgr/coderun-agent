// ==========================================
// CONVERSATION-UNIQUE TOOL CALL ID NORMALIZER
// ==========================================

var MAX_TOOL_CALL_ID_LEN = 40;

// Enforce [A-Za-z0-9_-] characters while trimming only the prefix when appending a suffix
function buildBoundedId(cleanBase, suffix) {
  var sfx = suffix ? String(suffix) : '';
  if (!sfx) {
    return cleanBase.slice(0, MAX_TOOL_CALL_ID_LEN);
  }
  if (sfx.length >= MAX_TOOL_CALL_ID_LEN) {
    return sfx.slice(sfx.length - MAX_TOOL_CALL_ID_LEN);
  }
  var maxPrefixLen = MAX_TOOL_CALL_ID_LEN - sfx.length;
  var trimmedPrefix = cleanBase.slice(0, maxPrefixLen);
  return trimmedPrefix + sfx;
}

// Normalize a tool_call_id once at assistant storage time to <= 40 safe chars, unique per conversation
export function normalizeConversationToolCallId(rawId, seq, usedIds) {
  var map = usedIds && typeof usedIds === 'object' ? usedIds : {};
  var rawStr = rawId != null ? String(rawId).trim() : '';
  var sanitized = rawStr.replace(/[^A-Za-z0-9_-]/g, '_');
  if (!sanitized) {
    sanitized = 'call';
  }

  var safeSeq = (typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) ? Math.floor(seq) : 0;
  var rawWasClean = rawStr === sanitized && sanitized.length > 0 && sanitized.length <= MAX_TOOL_CALL_ID_LEN;

  // Preserve valid, already-unique IDs unmodified on first encounter
  if (rawWasClean && !Object.prototype.hasOwnProperty.call(map, sanitized)) {
    map[sanitized] = true;
    return sanitized;
  }

  // Otherwise append __s<seq> (trimming original prefix only) and re-check uniqueness
  var seqSuffix = '__s' + safeSeq;
  var candidate = buildBoundedId(sanitized, seqSuffix);
  var disambiguator = 1;
  while (Object.prototype.hasOwnProperty.call(map, candidate)) {
    disambiguator++;
    candidate = buildBoundedId(sanitized, seqSuffix + '_' + disambiguator);
  }

  map[candidate] = true;
  return candidate;
}
