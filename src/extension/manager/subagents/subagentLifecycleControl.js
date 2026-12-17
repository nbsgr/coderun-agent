// subagentLifecycleControl.js
// Controls pause, resume, stop, batch-stop, and disposal for live and persisted subagents.
// Pure functions, traditional function declarations only.

import * as as from '../../agents/state/agentState.js';
import * as sl from '../../agents/subagents/subagentLifecycle.js';
import * as tm from '../../tools/terminalManager.js';
import * as pm from '../../tools/permissions.js';
import * as dm from '../../tools/diffManager.js';
import * as qm from '../../tools/questionManager.js';
import * as fn from './settleSubagent.js';
import * as rp from './releaseSubagentPause.js';
import * as ss from '../../repository/subagents/subagentStateStore.js';
import * as sr from './subagentRegistry.js';

// ==========================================
// SUBAGENT PAUSE, RESUME, STOP & DISPOSE
// ==========================================

export function pauseSubagent(subagentId, parentSessionId) {
  var rec = sr.getSubagent(subagentId, parentSessionId);
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (rec.status === 'paused' && !as.isTerminal(rec.sessionId)) {
    return { success: true, status: 'paused', agentId: subagentId };
  }
  if (as.isTerminal(rec.sessionId) || !sl.canPause(rec.status)) {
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
  if (as.isTerminal(rec.sessionId) || rec.result) {
    throw new Error("Subagent '" + subagentId + "' has already finished.");
  }
  if (!rec.pauseSignal.paused && rec.status !== 'paused') {
    return { success: true, status: 'running', agentId: subagentId };
  }

  // Only the loop moves the session out of a safe pause. An early resume just cancels the request.
  rp.releaseSubagentPause(rec);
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
  if (!rec && arguments.length === 2 && parentSessionId) {
    // Legacy two-argument calls supply a reason. Never guess between parents.
    for (var child of Object.values(sr.getRegistryState().subagents)) {
      if (child.agentId !== subagentId && child.identity.id !== subagentId) continue;
      if (rec) throw new Error('Ambiguous subagent ID. Specify the parent session.');
      rec = child;
    }
    stopReason = parentSessionId;
  }
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (rec.result || as.isTerminal(rec.sessionId)) {
    var terminal = rec.result?.status || as.getState(rec.sessionId);
    if (terminal !== 'stopped') throw new Error("Subagent '" + subagentId + "' has already finished.");
    return { success: true, status: terminal, agentId: subagentId };
  }
  rec.stopReason = stopReason || 'Stopped by user';
  rec.abortController.stopped = true;
  rec.abortController.abort();
  fn.settleSubagent(rec, null, null);
  try {
    tm.disposeSession(rec.sessionId);
  } catch (catchErr) {
    console.debug('[SUBAGENT] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }
  pm.cancelSessionPending(rec.sessionId);
  dm.cancelSession(rec.sessionId);
  qm.cancelSessionQuestions(rec.sessionId);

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
    if (rec.result || as.isTerminal(rec.sessionId) || !sl.canStop(rec.status)) continue;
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
      if (!rec.result && !as.isTerminal(rec.sessionId)) {
        stopSubagent(rec.agentId, sid, 'Parent session disposed');
      } else {
        tm.disposeSession(rec.sessionId);
        pm.cancelSessionPending(rec.sessionId);
        dm.cancelSession(rec.sessionId);
        qm.cancelSessionQuestions(rec.sessionId);
      }
      rec.detached = true;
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
  for (var key of Object.keys(state.persistedSubagents)) {
    if (state.persistedSubagents[key]?.parentSessionId !== sid) continue;
    delete state.persistedSubagents[key];
    delete persisted[key];
    persistedChanged = true;
  }
  if (persistedChanged && ctx) {
    ss.writePersistedSubagents(ctx, persisted);
  }
  delete state.subagentsByParent[sid];
}
