// ==========================================
// RESTORE A VERIFIED SUBAGENT RESPONSE
// ==========================================
// Join the exact subagent identifier to a durable child session. Never infer by timing.
export function restoreChildResult(call, messages, children) {
  var args = call.function.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch (error) {
      console.debug('[RECOVERY] Incomplete child arguments:', error.message);
      return null;
    }
  }
  if (!args?.id) return null;
  var sessions = new Set();
  for (var row of messages) {
    var agents = row.rawResult?.subagents || row.result?.subagents;
    if (!Array.isArray(agents)) continue;
    for (var agent of agents) {
      if (agent.id === args.id && agent.sessionId && children.has(agent.sessionId)) sessions.add(agent.sessionId);
    }
  }
  if (sessions.size !== 1) return null;
  var sessionId = sessions.values().next().value;
  var child = children.get(sessionId);
  for (var event of child.events) {
    if (event.type !== 'child_result' || event.data.sessionId !== sessionId) continue;
    var result = event.data.loopResult;
    if (typeof result?.content !== 'string') continue;
    return {
      role: 'tool', kind: 'tool', msgId: sessionId + '-tool-' + call.id,
      tool_call_id: call.id, tool_name: 'subagent_response', content: result.content,
      result: { agentId: args.id, subagent_id: args.id, name: args.name, role: args.role,
        status: event.data.status, output: result.content, result, args, sessionId }
    };
  }
  return null;
}
