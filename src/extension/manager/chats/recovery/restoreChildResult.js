// ==========================================
// RESTORE A VERIFIED SUBAGENT RESPONSE
// ==========================================
import * as ci from '../../../agents/subagents/childResponseId.js';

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
  // A named execution remains authoritative when the worker has been reused.
  var exact = args.subagentSessionId || call.subagentSessionId;
  // Synthetic calls carry a stable session digest even if a legacy UI omitted the session field.
  if (/^call_resp_[a-f0-9]{28}$/.test(call.id)) {
    for (var sid of children.keys()) {
      if (sid && ci.childResponseId(sid) === call.id) sessions.add(sid);
    }
    if (sessions.size !== 1 || (exact && !sessions.has(exact))) return null;
    exact = sessions.values().next().value;
  }
  if (exact) {
    if (!children.has(exact)) return null;
    sessions.add(exact);
  }
  for (var row of exact ? [] : messages) {
    var agents = row.rawResult?.subagents || row.result?.subagents;
    if (!Array.isArray(agents)) continue;
    for (var agent of agents) {
      if (agent.id === args.id && agent.sessionId && children.has(agent.sessionId)) sessions.add(agent.sessionId);
    }
  }
  if (sessions.size !== 1) return null;
  var sessionId = sessions.values().next().value;
  var child = children.get(sessionId);
  if (!Array.isArray(child?.events)) return null;
  for (var event of child.events) {
    if (event.type === 'child_prompt' && event.data?.agentId && event.data.agentId !== args.id) return null;
    if (event.type !== 'child_result' || event.data.sessionId !== sessionId) continue;
    var result = event.data.loopResult?.content ? event.data.loopResult : event.data.result;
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
