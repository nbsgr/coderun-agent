// ==========================================
// MATCH SUBAGENT UI RECORDS BY EXECUTION
// ==========================================
// Legacy records without a session can match by exact agent ID only.
export function matchesChildSession(current, incoming) {
  if (current.sessionId && incoming.sessionId) return current.sessionId === incoming.sessionId;
  return Boolean((incoming.agentId && current.agentId === incoming.agentId) ||
    (incoming.id && current.id === incoming.id));
}
