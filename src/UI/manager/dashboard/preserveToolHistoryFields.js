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

var PRESERVED_UI_RESULT_KEYS = [
  'success',
  'outcomeStatus',
  'error',
  'exitCode',
  'timedOut',
  'stopped',
  'cancelled',
  'diffSnapshot',
  'permissionRecord',
  'checkpoint_id',
  'entries',
  'matches',
  'results',
  'media',
  'mediaList',
  'stdout',
  'stderr',
  'output',
  'info',
  'symbols',
  'definitions',
  'references',
  'plan'
];

function mergeUiToolResultFields(nextMsg, existingMsg) {
  var oldRes = (existingMsg && existingMsg.result && typeof existingMsg.result === 'object') ? existingMsg.result : null;
  var nextRes = (nextMsg && nextMsg.result && typeof nextMsg.result === 'object') ? nextMsg.result : null;
  if (!nextRes && oldRes) {
    nextMsg.result = Object.assign({}, oldRes);
    return;
  }
  if (!nextRes || !oldRes) return;
  var mergedRes = Object.assign({}, nextRes);
  for (var ki = 0; ki < PRESERVED_UI_RESULT_KEYS.length; ki++) {
    var key = PRESERVED_UI_RESULT_KEYS[ki];
    if (mergedRes[key] === undefined && oldRes[key] !== undefined) {
      mergedRes[key] = oldRes[key];
    }
  }
  if (mergedRes._explicitClear !== true) {
    var strKeys = ['content', 'stdout', 'stderr', 'output'];
    for (var si = 0; si < strKeys.length; si++) {
      var sk = strKeys[si];
      var oldRich = typeof oldRes[sk] === 'string' && oldRes[sk].length > 0 && !isCompactedWireOutputText(oldRes[sk]);
      if (oldRich && (mergedRes[sk] === undefined || mergedRes[sk] === '' || isCompactedWireOutputText(mergedRes[sk]))) {
        mergedRes[sk] = oldRes[sk];
      }
    }
  }
  nextMsg.result = mergedRes;
}

// Preserve rich tool outputs, diff snapshots, permissions, and media across history batch merges
export function preserveExistingToolFields(nextMsg, existingMsg) {
  if (!nextMsg || !existingMsg || nextMsg.role !== 'tool') return nextMsg;

  if (!nextMsg.tool_name && existingMsg.tool_name) {
    nextMsg.tool_name = existingMsg.tool_name;
  }
  mergeUiToolResultFields(nextMsg, existingMsg);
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

function mergeUiAssistantToolCalls(existingCalls, incomingCalls) {
  if (!Array.isArray(existingCalls) || existingCalls.length === 0) return incomingCalls;
  if (!Array.isArray(incomingCalls) || incomingCalls.length === 0) return existingCalls.slice();
  if (existingCalls.length > incomingCalls.length) return existingCalls.slice();
  var oldById = Object.create(null);
  for (var oi = 0; oi < existingCalls.length; oi++) {
    if (existingCalls[oi] && existingCalls[oi].id) oldById[existingCalls[oi].id] = existingCalls[oi];
  }
  var mergedCalls = [];
  for (var ii = 0; ii < incomingCalls.length; ii++) {
    var nextTc = incomingCalls[ii];
    if (!nextTc || typeof nextTc !== 'object') {
      mergedCalls.push(nextTc);
      continue;
    }
    var oldTc = (nextTc.id && oldById[nextTc.id]) || (!nextTc.id && existingCalls[ii] && !existingCalls[ii].id ? existingCalls[ii] : null);
    if (!oldTc) {
      mergedCalls.push(nextTc);
      continue;
    }
    var combinedTc = Object.assign({}, oldTc, nextTc);
    if (!combinedTc.thoughtSignature && oldTc.thoughtSignature) combinedTc.thoughtSignature = oldTc.thoughtSignature;
    if (!combinedTc.extra_content && oldTc.extra_content) combinedTc.extra_content = oldTc.extra_content;
    if (oldTc.function && typeof oldTc.function === 'object') {
      var mergedFn = Object.assign({}, oldTc.function, nextTc.function || {});
      var rawNewArgs = nextTc.function && nextTc.function.arguments;
      if ((typeof rawNewArgs === 'string' && rawNewArgs.indexOf('"_omitted_chars"') !== -1) || !rawNewArgs) {
        if (oldTc.function.arguments) mergedFn.arguments = oldTc.function.arguments;
      }
      combinedTc.function = mergedFn;
    }
    mergedCalls.push(combinedTc);
  }
  return mergedCalls;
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
    } else {
      nextMsg.tool_calls = mergeUiAssistantToolCalls(existingMsg.tool_calls, nextMsg.tool_calls);
    }
  }
  if (!nextMsg.thinking && existingMsg.thinking) nextMsg.thinking = existingMsg.thinking;
  if (!nextMsg.reasoning_content && existingMsg.reasoning_content) nextMsg.reasoning_content = existingMsg.reasoning_content;
  if (!nextMsg.thought && existingMsg.thought) nextMsg.thought = existingMsg.thought;
  if (!nextMsg.reasoning && existingMsg.reasoning) nextMsg.reasoning = existingMsg.reasoning;
  if (!nextMsg.thinkingKey && existingMsg.thinkingKey) nextMsg.thinkingKey = existingMsg.thinkingKey;
  return nextMsg;
}
