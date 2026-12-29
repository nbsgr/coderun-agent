// ==========================================
// PROVIDER WIRE SANITIZER & ALTERNATION GUARD
// ==========================================

var INTERNAL_STRIPPED_KEYS = [
  'seq',
  'kind',
  'outcomeStatus',
  'result',
  'permissionRecord',
  'diffSnapshot',
  'checkpoint_id',
  'isSystemFeedback',
  'source',
  'feedbackType',
  '_isCompactedCheckpoint',
  '_isPreFlightNotice',
  '_isHistoricalCompactedStub',
  '_hasCompactedCheckpointPrefix',
  '_originalUserContent',
  '_stepFoldSummary'
];

// Build provider-compliant wire tool_call_id string per providerCaps.toolCallIdPattern (T3)
function formatWireToolCallId(patternMode, ordinalIndex, originalId) {
  if (patternMode === 'strict9') {
    var base = ordinalIndex.toString(36).toUpperCase();
    while (base.length < 8) {
      base = '0' + base;
    }
    return ('C' + base).slice(-9);
  }
  if (patternMode === 'alnum40') {
    var clean = String(originalId || ('call_' + ordinalIndex)).replace(/[^A-Za-z0-9_-]/g, '_');
    return (clean || ('call_' + ordinalIndex)).slice(0, 40);
  }
  return String(originalId || ('call_' + ordinalIndex));
}

// Resolve fallback string content for tool messages whose direct content field is empty
function resolveSanitizedToolContent(msg) {
  if (!msg) return '(empty tool output)';
  if (typeof msg.content === 'string' && msg.content.length > 0) {
    return msg.content;
  }
  if (msg.content !== undefined && msg.content !== null && msg.content !== '') {
    return msg.content;
  }
  if (msg.result && typeof msg.result === 'object') {
    var r = msg.result;
    if (typeof r.content === 'string' && r.content.length > 0) return r.content;
    if (typeof r.output === 'string' && r.output.length > 0) return r.output;
    if (typeof r.stdout === 'string' && r.stdout.length > 0) return r.stdout;
    if (typeof r.message === 'string' && r.message.length > 0) return r.message;
  }
  return '(empty tool output)';
}

// Strip internal fields, reconcile orphan tool_calls, merge consecutive user turns when required (T8), and normalize wire IDs (T3)
export function sanitizeProviderWireWithMap(messages, providerCaps) {
  var list = Array.isArray(messages) ? messages : [];
  var caps = providerCaps || {};
  var patternMode = caps.toolCallIdPattern || 'alnum40';
  var mergeConsecutiveUsers = Boolean(caps.requiresAlternation);

  // Collect all tool_call_id values answered by a tool response so orphan calls are stripped
  var answeredIds = Object.create(null);
  for (var ai = 0; ai < list.length; ai++) {
    var aMsg = list[ai];
    if (aMsg && aMsg.role === 'tool' && aMsg.tool_call_id) {
      answeredIds[String(aMsg.tool_call_id)] = true;
    }
  }

  var idMap = {};
  var origByWireId = {};
  var nextOrd = 1;

  // Assign consistent wire IDs first across every answered assistant tool_call entry
  for (var si = 0; si < list.length; si++) {
    var src = list[si];
    if (!src || src.role !== 'assistant' || !Array.isArray(src.tool_calls)) continue;
    for (var ti = 0; ti < src.tool_calls.length; ti++) {
      var tc = src.tool_calls[ti];
      if (!tc) continue;
      var origId = tc.id || ('call_' + si + '_' + ti);
      if (tc.id && !answeredIds[String(tc.id)]) continue;
      if (!Object.prototype.hasOwnProperty.call(idMap, origId)) {
        var mapped = formatWireToolCallId(patternMode, nextOrd++, origId);
        idMap[origId] = mapped;
        origByWireId[mapped] = origId;
      }
    }
  }

  var sanitized = [];
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (!m || typeof m !== 'object') continue;
    var clean = {};
    clean.role = m.role;
    clean.content = m.role === 'tool'
      ? resolveSanitizedToolContent(m)
      : (m.content !== undefined ? m.content : (m.role === 'assistant' ? null : ''));
    if (m.name && m.role === 'tool') clean.name = m.name;
    else if (m.tool_name && m.role === 'tool') clean.name = m.tool_name;
    if (m.tool_name && m.role === 'tool') clean.tool_name = m.tool_name;

    if (m.reasoning_content) clean.reasoning_content = m.reasoning_content;
    else if (m.thinking) clean.thinking = m.thinking;
    if (m.thought) clean.thought = m.thought;
    if (m.thoughtSignature) clean.thoughtSignature = m.thoughtSignature;
    if (m.thinkingKey) clean.thinkingKey = m.thinkingKey;
    if (Array.isArray(m.images) && m.images.length > 0) clean.images = m.images.slice();
    if (m.role === 'user' && m.attachments?.length) clean.attachments = m.attachments.slice();
    if (m.image && !clean.images) clean.images = [m.image];

    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      var mappedCalls = [];
      for (var c = 0; c < m.tool_calls.length; c++) {
        var origTc = m.tool_calls[c];
        if (!origTc) continue;
        if (origTc.id && !answeredIds[String(origTc.id)]) continue;
        var origKey = origTc.id || ('call_' + i + '_' + c);
        var wireId = idMap[origKey] || formatWireToolCallId(patternMode, nextOrd++, origKey);
        mappedCalls.push({
          id: wireId,
          type: origTc.type || 'function',
          function: origTc.function ? Object.assign({}, origTc.function) : { name: 'tool', arguments: '{}' }
        });
      }
      if (mappedCalls.length > 0) {
        clean.tool_calls = mappedCalls;
      } else if (!clean.content || !String(clean.content).trim()) {
        clean.content = '(Request stopped before tool execution)';
      }
    } else if (m.role === 'assistant' && (!clean.content || !String(clean.content).trim()) && !clean.reasoning_content && !clean.thinking && !clean.thought) {
      clean.content = '(No response)';
    }

    if (m.role === 'tool') {
      var rawTid = m.tool_call_id || '';
      clean.tool_call_id = (rawTid && idMap[rawTid]) ? idMap[rawTid] : formatWireToolCallId(patternMode, nextOrd++, rawTid);
    }

    // Ensure zero internal properties leak through
    for (var k = 0; k < INTERNAL_STRIPPED_KEYS.length; k++) {
      if (Object.prototype.hasOwnProperty.call(clean, INTERNAL_STRIPPED_KEYS[k])) {
        delete clean[INTERNAL_STRIPPED_KEYS[k]];
      }
    }

    // Enforce alternation by merging consecutive role:'user' messages when provider requires it (T8)
    var prevOut = sanitized.length > 0 ? sanitized[sanitized.length - 1] : null;
    if (mergeConsecutiveUsers && prevOut && prevOut.role === 'user' && clean.role === 'user') {
      prevOut.content = String(prevOut.content || '') + '\n\n' + String(clean.content || '');
      if (clean.attachments?.length) prevOut.attachments = (prevOut.attachments || []).concat(clean.attachments);
      if (Array.isArray(clean.images) && clean.images.length > 0) {
        prevOut.images = (prevOut.images || []).concat(clean.images);
      }
      continue;
    }

    sanitized.push(clean);
  }

  return { wire: sanitized, origByWireId: origByWireId };
}

// Backward-compatible flat wire array return wrapper
export function sanitizeProviderWire(messages, providerCaps) {
  return sanitizeProviderWireWithMap(messages, providerCaps).wire;
}
