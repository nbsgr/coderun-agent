// ==========================================
// PRIVACY-SAFE CHAT EVENT METADATA LOGGER
// ==========================================
// Emits opt-in metadata diagnostics for chat events without serializing or logging message content.

function isDebugChatEventsEnabled() {
  return typeof window !== 'undefined' && Boolean(window && window.CODERUN_DEBUG_CHAT_EVENTS === true);
}

// Log sanitized event metadata (types and sizes only) when diagnostics are explicitly enabled.
export function logChatEventMeta(ev) {
  if (!isDebugChatEventsEnabled() || !ev || typeof ev !== 'object') {
    return;
  }
  var msg = (ev.message && typeof ev.message === 'object') ? ev.message : null;
  var meta = {
    type: ev.type || (msg ? 'message' : 'unknown'),
    contentLength: typeof ev.content === 'string'
      ? ev.content.length
      : (msg && typeof msg.content === 'string' ? msg.content.length : 0),
    thinkingLength: typeof ev.thinking === 'string'
      ? ev.thinking.length
      : (msg && typeof msg.thinking === 'string' ? msg.thinking.length : 0),
    toolCallCount: msg && Array.isArray(msg.tool_calls) ? msg.tool_calls.length : 0,
    messageCount: Array.isArray(ev.messages) ? ev.messages.length : 0
  };
  console.log('[CHATSPACE] EVENT_META', meta);
}

// Log non-sensitive summary counts for chat_history_update events when diagnostics are enabled.
export function logHistoryUpdateMeta(messages) {
  if (!isDebugChatEventsEnabled()) {
    return;
  }
  var list = Array.isArray(messages) ? messages : [];
  var assistantCount = 0;
  var thinkingCount = 0;
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (m && m.role === 'assistant') {
      assistantCount++;
      if (m.thinking) thinkingCount++;
    }
  }
  console.log('[CHATSPACE] HISTORY_UPDATE_META', {
    messageCount: list.length,
    assistantCount: assistantCount,
    withThinkingCount: thinkingCount
  });
}
