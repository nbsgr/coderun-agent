// ==========================================
// RESTORE CHILD CHAT AND TRACE FROM THE SAME SESSION
// ==========================================
import * as mt from './mergeChildTrace.js';
import * as ci from '../../agents/subagents/childResponseId.js';
import * as rs from './restoreChildSteps.js';

// A journal can outlive both the registry and the final trace file.
export function restoreChildSession(parentId, sid, events, saved, disk) {
  var prompt = events[0]?.data || {};
  var end;
  var input;
  for (var event of events) {
    if (event.type === 'child_result') end = event.data;
    if (event.type === 'child_input') input = event.data;
    if (event.type === 'child_snapshot' && event.data.trace?.sessionId === sid &&
        event.data.trace.parentSessionId === parentId) disk = mt.mergeChildTrace(disk, event.data.trace);
  }
  var trace = mt.mergeChildTrace(disk, saved?.trace) || {};
  if (trace === disk) trace = structuredClone(disk);
  var task = prompt.task || saved?.task || trace.task || trace.user?.query || '';
  var agentId = prompt.agentId || saved?.agentId || trace.agentId || sid;
  var status = end?.status || (trace.completedAt && trace.status) || saved?.status || 'interrupted';
  var startedAt = prompt.startedAt || trace.startedAt || saved?.startedAt || events[0]?.time;
  var completedAt = end?.completedAt || trace.completedAt || saved?.completedAt;
  var identity = { agentId, sessionId: sid, parentSessionId: parentId, task, status, startedAt, completedAt,
    name: prompt.name || saved?.name || trace.name || agentId, role: prompt.role || saved?.role || trace.role || 'coder',
    model: input?.model || prompt.model || trace.model || saved?.model,
    provider: input?.provider || prompt.provider || trace.provider || saved?.provider };
  Object.assign(trace, identity, { id: trace.id || sid, agentType: 'subagent' });
  trace.user ||= { query: task };
  trace.contextPrompt = prompt.context ?? trace.contextPrompt ?? '';
  if (input?.messages) trace.inputMessages = input.messages;
  rs.restoreChildSteps(trace, events);
  var response = end?.loopResult;
  // Recover the final non-tool iteration if shutdown preceded the terminal event.
  var last = trace.steps.at(-1);
  var partial = last?.toolCalls?.length ? null : last?.llmCall;
  var text = preferComplete(response?.content, end?.result?.content, trace.finalResponse?.text,
    trace.finalResponse?.content, saved?.result?.content, partial?.content);
  var thinking = preferComplete(response?.thinking, end?.result?.thinking, trace.finalResponse?.thinking,
    saved?.result?.thinking, partial?.thinking);
  trace.finalResponse = Object.assign({}, trace.finalResponse, { text, thinking });
  var result = Object.assign({ agentId, subagent_id: agentId, name: identity.name, role: identity.role,
    task, metrics: trace.metrics }, saved?.result, end?.result, response, {
    sessionId: sid, responseCallId: ci.childResponseId(sid), status, success: status === 'completed', content: text, thinking
  });
  var error = result.failure?.message || end?.reason || saved?.error || trace.error || response?.error;
  if (!result.success && error && !result.failure) result.failure = { message: error, type: status };
  var count = 0;
  for (var step of trace.steps) count += step.toolCalls?.length || 0;
  return Object.assign({ id: agentId, execution: prompt.execution }, saved, identity,
    { state: status, error, toolsExecuted: count, result, trace, canResume: false, canStop: false });
}

// A shorter verified prefix cannot replace the remainder of a saved answer.
function preferComplete(...sources) {
  var best = '';
  for (var value of sources) {
    // Keep source priority when texts disagree. Only extend a proven prefix.
    if (typeof value === 'string' && value.startsWith(best)) best = value;
  }
  return best;
}
