// ==========================================
// FINALIZE A CHILD SESSION ONCE
// ==========================================
import * as as from '../../agents/state/agentState.js';
import * as et from '../../execution/executionTrace.js';
import * as mm from '../../context/session/memoryManager.js';
import * as rs from './resolveSubagentStatus.js';
import * as br from './buildSubagentResult.js';
import * as rp from './releaseSubagentPause.js';

// Commit the result synchronously before notifying observers or starting asynchronous disk work.
export function settleSubagent(record, loop, error) {
  if (record.result) return record.result;
  clearTimeout(record.timeoutTimer);
  record.timeoutTimer = null;
  rp.releaseSubagentPause(record);
  var sid = record.sessionId;
  var status = rs.resolveSubagentStatus(record, loop, error);
  record.status = status;
  record.completedAt ||= Date.now();
  record.error = status === 'failed' ? error || null : null;
  if (!as.isTerminal(sid)) {
    as.transitionWithTrace(status === 'interrupted' ? 'stopped' : status, sid, et);
  }
  var trace = et.getActiveTrace(sid);
  if (trace && !trace.completedAt) {
    trace = et.finishRun(sid, status, { filesTouched: mm.getFilesModified(sid), error: error?.message });
  }
  record.trace = trace || record.trace || et.getTraces(sid)?.at(-1);
  if (record.trace) {
    var identity = record.identity;
    Object.assign(record.trace, { parentSessionId: record.parentSessionId, agentType: 'subagent',
      agentId: record.agentId, role: identity.role, name: identity.name, task: identity.task });
  }
  record.result = br.buildSubagentResult(record, loop, error);
  if (record.resolveStop && record.abortController.stopped) record.resolveStop(record.result);
  record.resolveStop = null;
  record.finishedTools?.clear();
  record.durable = persistCompletion(record, loop).then(publishCompletion);
  record.durable.catch(reportFailure);
  return record.result;
}

// Only publish terminal events after the child journal and registry have acknowledged the result.
function publishCompletion(record) {
  var identity = record.identity;
  var status = record.status;
  var sid = record.sessionId;
  record.committed = true;
  if (record.trace && !record.finalTraceSent) {
    notifyParent(record, { type: 'trace_updated', sessionId: sid, trace: record.trace });
  }
  if (record.pendingDone) {
    notifyParent(record, record.pendingDone);
    record.pendingDone = null;
  }
  var eventType = status === 'completed' ? 'subagent_completed' : 'subagent_failed';
  if (status === 'stopped' || status === 'cancelled' || status === 'interrupted') eventType = 'subagent_stopped';
  notifyParent(record, {
    type: eventType, status, subagent_id: identity.id, agentId: record.agentId, id: identity.id,
    name: identity.name, role: identity.role, task: identity.task, args: record.args,
    sessionId: record.parentSessionId, parentSessionId: record.parentSessionId, subagentSessionId: sid,
    trace: record.trace || null, result: record.result, reason: record.stopReason, error: record.result.failure || null
  });
  return record.result;
}

// A disconnected parent view cannot invalidate a committed result.
function notifyParent(record, event) {
  try {
    record.sendEvent(event);
  } catch (eventError) {
    console.error('[SUBAGENT] Failed to notify parent', record.sessionId, eventError);
  }
}

// Wait for durable child events, the registry and trace before acknowledging completion.
async function persistCompletion(record, loop) {
  if (record.opening) await record.opening;
  var writer = record.journal;
  if (writer) {
    writer.record('child_result', { sessionId: record.sessionId, status: record.status,
      completedAt: record.completedAt, reason: record.stopReason, result: record.result, loopResult: loop || record.result });
  }
  var flushed = writer?.finish ? writer.finish() : writer?.flush?.();
  var writes = await Promise.allSettled([flushed, record.trace && et.saveTraceToDisk(null, record.sessionId)]);
  for (var write of writes) {
    if (write.status === 'rejected') throw write.reason;
  }
  if (record.trace && !writes[1].value) throw new Error('Child trace persistence failed');
  if (await record.persistRecord(record) === false) throw new Error('Child registry persistence failed');
  return record;
}

function reportFailure(error) {
  console.error('[SUBAGENT] Child persistence failed:', error.message);
}
