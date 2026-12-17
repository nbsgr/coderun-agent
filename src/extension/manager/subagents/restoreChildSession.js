// ==========================================
// RESTORE CHILD CHAT AND TRACE FROM THE SAME SESSION
// ==========================================
import * as rs from './restoreChildSteps.js';

// A journal can outlive both the registry and the final trace file.
export function restoreChildSession(parentId, sid, events, saved, disk) {
  var prompt = events[0]?.data || {};
  var end;
  var input;
  for (var event of events) {
    if (event.type === 'child_result') end = event.data;
    if (event.type === 'child_input') input = event.data;
    if (event.type === 'child_snapshot' && !disk && event.data.trace?.sessionId === sid &&
        event.data.trace.parentSessionId === parentId) disk = event.data.trace;
  }
  var source = disk || saved?.trace || {};
  if (saved?.trace?.steps?.length > (source.steps?.length || 0)) source = saved.trace;
  var trace = structuredClone(source);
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
  var text = response?.content || trace.finalResponse?.text || trace.finalResponse?.content || saved?.result?.content || '';
  var thinking = response?.thinking || trace.finalResponse?.thinking || '';
  trace.finalResponse = Object.assign({}, trace.finalResponse, { text, thinking });
  var result = Object.assign({}, saved?.result, { status, success: status === 'completed', content: text, thinking });
  var count = 0;
  for (var step of trace.steps) count += step.toolCalls?.length || 0;
  return Object.assign({ id: agentId, execution: prompt.execution }, saved, identity,
    { state: status, toolsExecuted: count, result, trace, canResume: false, canStop: false });
}
