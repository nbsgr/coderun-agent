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
  var identity = record.identity;
  if (record.trace) {
    Object.assign(record.trace, { parentSessionId: record.parentSessionId, agentType: 'subagent',
      agentId: record.agentId, role: identity.role, name: identity.name, task: identity.task });
  }
  record.result = br.buildSubagentResult(record, loop, error);
  if (record.resolveStop && record.abortController.stopped) record.resolveStop(record.result);
  record.resolveStop = null;
  record.finishedTools?.clear();
  record.persistRecord(record);
  if (record.trace) record.traceSave = et.saveTraceToDisk(null, sid);
  if (record.journal) {
    try {
      record.journal.record('child_result', { sessionId: sid, status, loopResult: loop || record.result });
    } catch (journalError) {
      console.error('[SUBAGENT] Failed to journal child result', sid, journalError);
    }
  }
  if (record.trace && !record.finalTraceSent) {
    notifyParent(record, { type: 'trace_updated', sessionId: sid, trace: record.trace });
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
