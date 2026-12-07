// subagentLifecycleControl.js
// Controls pause, resume, stop, batch-stop, and disposal for live and persisted subagents.
// Pure functions, traditional function declarations only.

import * as as from '../../agents/state/agentState.js';
import * as sl from '../../agents/subagents/subagentLifecycle.js';
import * as tm from '../../tools/terminalManager.js';
import * as pm from '../../tools/permissions.js';
import * as dm from '../../tools/diffManager.js';
import * as qm from '../../tools/questionManager.js';
import * as et from '../../execution/executionTrace.js';
import * as ss from '../../repository/subagents/subagentStateStore.js';
import * as sr from './subagentRegistry.js';

// ==========================================
// SUBAGENT PAUSE, RESUME, STOP & DISPOSE
// ==========================================

export function pauseSubagent(subagentId, parentSessionId) {
  var rec = sr.getSubagent(subagentId, parentSessionId);
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (!sl.canPause(rec.status || rec.sessionId)) {
    throw new Error("Subagent '" + subagentId + "' cannot be paused in its current state.");
  }
  if (!rec.pauseSignal.paused) {
    function makeResumePromise(resolve) {
      rec.pauseSignal.resumeResolve = resolve;
    }
    rec.pauseSignal.paused = true;
    rec.pauseSignal.resumePromise = new Promise(makeResumePromise);
  }
  rec.safePaused = false;
  rec.status = 'paused';
  sr.persistRecord(rec);

  if (typeof rec.sendEvent === 'function') {
    rec.sendEvent({
      type: 'subagent_status',
      subagent_id: subagentId,
      agentId: subagentId,
      sessionId: rec.sessionId,
      status: 'pausing'
    });
  }
  return { success: true, status: 'paused', agentId: subagentId };
}

export function resumeSubagent(subagentId, parentSessionId) {
  var rec = sr.getSubagent(subagentId, parentSessionId);
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (!rec.pauseSignal.paused && rec.status !== 'paused') {
    return { success: true, status: 'running', agentId: subagentId };
  }

  rec.pauseSignal.paused = false;
  if (typeof rec.pauseSignal.resumeResolve === 'function') {
    rec.pauseSignal.resumeResolve();
  }
  rec.pauseSignal.resumePromise = null;
  rec.pauseSignal.resumeResolve = null;
  rec.safePaused = false;
  try {
    as.transition('thinking', rec.sessionId);
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }
  rec.status = 'running';
  sr.persistRecord(rec);

  if (typeof rec.sendEvent === 'function') {
    rec.sendEvent({
      type: 'subagent_resumed',
      subagent_id: subagentId,
      agentId: subagentId,
      sessionId: rec.sessionId
    });
  }
  return { success: true, status: 'running', agentId: subagentId };
}

export function stopSubagent(subagentId, parentSessionId, reason) {
  var rec = sr.getSubagent(subagentId, parentSessionId);
  var stopReason = reason;
  if (!rec && reason === undefined && parentSessionId) {
    rec = sr.getSubagent(subagentId);
    stopReason = parentSessionId;
  }
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (rec.timeoutTimer) {
    clearTimeout(rec.timeoutTimer);
    rec.timeoutTimer = null;
  }
  rec.abortController.stopped = true;
  try {
    rec.abortController.abort();
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }

  if (rec.pauseSignal.paused) {
    rec.pauseSignal.paused = false;
    if (typeof rec.pauseSignal.resumeResolve === 'function') {
      rec.pauseSignal.resumeResolve();
    }
    rec.pauseSignal.resumePromise = null;
    rec.pauseSignal.resumeResolve = null;
  }
  try {
    as.transition('stopped', rec.sessionId);
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }
  rec.status = 'stopped';
  rec.completedAt = Date.now();
  sr.persistRecord(rec);

  try {
    tm.disposeSession(rec.sessionId);
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }
  pm.cancelSessionPending(rec.sessionId);
  dm.cancelSession(rec.sessionId);
  qm.cancelSessionQuestions(rec.sessionId);

  try {
    et.finishRun(rec.sessionId, 'stopped');
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }

  if (typeof rec.sendEvent === 'function') {
    rec.sendEvent({
      type: 'subagent_stopped',
      subagent_id: subagentId,
      agentId: subagentId,
      sessionId: rec.sessionId,
      reason: stopReason || 'Stopped by user'
    });
  }
  return { success: true, status: 'stopped', agentId: subagentId };
}

export function stopSubagents(parentSessionId, reason) {
  var sid = parentSessionId || 'default';
  var state = sr.getRegistryState();
  var ids = (state.subagentsByParent[sid] || []).slice();
  var results = [];
  for (var i = 0; i < ids.length; i++) {
    var rec = state.subagents[sid + ':' + ids[i]];
    if (!rec) continue;
    if (rec.status === 'completed' || rec.status === 'failed' || rec.status === 'stopped') continue;
    results.push(stopSubagent(rec.identity.id, sid, reason || 'Parent agent stopped'));
  }
  return results;
}

export function stopAllSubagents(reason) {
  var results = [];
  var state = sr.getRegistryState();
  var parentSessionIds = Object.keys(state.subagentsByParent);
  for (var i = 0; i < parentSessionIds.length; i++) {
    var stopped = stopSubagents(parentSessionIds[i], reason || 'Parent agent stopped');
    results = results.concat(stopped);
  }
  return results;
}

export function disposeSubagents(parentSessionId) {
  var sid = parentSessionId || 'default';
  var state = sr.getRegistryState();
  var ctx = sr.getStorageContext();
  var ids = (state.subagentsByParent[sid] || []).slice();
  var persisted = ss.readPersistedSubagents(ctx);
  var persistedChanged = false;

  for (var i = 0; i < ids.length; i++) {
    var recKey = sid + ':' + ids[i];
    var rec = state.subagents[recKey];
    if (rec) {
      if (rec.timeoutTimer) {
        clearTimeout(rec.timeoutTimer);
        rec.timeoutTimer = null;
      }
      rec.abortController.stopped = true;
      try {
        rec.abortController.abort();
      } catch (catchErr) {
        console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
      }
      if (rec.pauseSignal && rec.pauseSignal.paused && typeof rec.pauseSignal.resumeResolve === 'function') {
        rec.pauseSignal.resumeResolve();
      }
      try {
        tm.disposeSession(rec.sessionId);
      } catch (catchErr2) {
        console.debug('[SUBAGENT] Non-fatal fallback:', catchErr2 ? catchErr2.message : catchErr2);
      }
      pm.cancelSessionPending(rec.sessionId);
      dm.cancelSession(rec.sessionId);
      qm.cancelSessionQuestions(rec.sessionId);
      delete state.subagents[recKey];
    }
    if (state.persistedSubagents && state.persistedSubagents[recKey]) {
      delete state.persistedSubagents[recKey];
    }
    if (persisted && persisted[recKey]) {
      delete persisted[recKey];
      persistedChanged = true;
    }
  }
  if (persistedChanged && ctx) {
    ss.writePersistedSubagents(ctx, persisted);
  }
  delete state.subagentsByParent[sid];
}
