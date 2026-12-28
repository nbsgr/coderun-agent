// subagentRegistry.js
// Manages active/persisted subagent state, limits, defaults, queries, counts, and startup reconciliation.
// Pure functions, traditional function declarations only.

import * as fn from './settleSubagent.js';
import * as as from '../../agents/state/agentState.js';
import * as st from '../../agents/subagents/subagentTypes.js';
import * as sl from '../../agents/subagents/subagentLifecycle.js';
import * as mm from '../../context/session/memoryManager.js';
import * as et from '../../execution/executionTrace.js';
import * as ss from '../../repository/subagents/subagentStateStore.js';

// ==========================================
// SUBAGENT STATE STORE & QUERIES
// ==========================================

var subagents = {};
var subagentsByParent = Object.create(null);
var persistedSubagents = {};
var storageContext = null;
var agentRunner = null;
var limits = st.getDefaultLimits();
var subagentDefaults = { provider: '', model: '' };

export function getRegistryState() {
  return {
    subagents: subagents,
    subagentsByParent: subagentsByParent,
    persistedSubagents: persistedSubagents
  };
}

export function getStorageContext() {
  return storageContext;
}

export function persistRecord(record) {
  if (!record || !storageContext || !storageContext.globalState) return;
  var activeKey = record.parentSessionId + ':' + record.agentId;
  var key = record.parentSessionId + ':' + record.sessionId;
  if (record.detached || (subagents[activeKey] && subagents[activeKey] !== record)) return;
  var persisted = ss.readPersistedSubagents(storageContext);

  var subTrace = et.getActiveTrace(record.sessionId);
  if (!subTrace) {
    var completedList = et.getTraces(record.sessionId);
    if (completedList && completedList.length) {
      subTrace = completedList[completedList.length - 1];
    }
  }

  if (persisted[activeKey]?.sessionId === record.sessionId) {
    delete persisted[activeKey];
    delete persistedSubagents[activeKey];
  }
  persisted[key] = {
    agentId: record.agentId,
    id: (record.identity && record.identity.id) || record.id || record.agentId,
    name: (record.identity && record.identity.name) || record.name || record.role,
    role: record.role,
    task: (record.identity && record.identity.task) || record.task || '',
    execution: (record.identity && record.identity.execution) || record.execution || 'async',
    sessionId: record.sessionId,
    parentSessionId: record.parentSessionId,
    parentAgentId: (record.identity && record.identity.parentAgentId) || record.parentAgentId,
    rootSessionId: (record.identity && record.identity.rootSessionId) || record.rootSessionId,
    status: record.status,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    result: record.result || null,
    error: record.error ? (record.error.message || String(record.error)) : null,
    trace: subTrace || record.trace || null,
    diffs: record.diffs || [],
    provider: record.provider || (subTrace && subTrace.provider) || (record.config && record.config.provider) || '',
    model: record.model || (subTrace && subTrace.model) || (record.config && record.config.model) || ''
  };
  persistedSubagents[key] = persisted[key];
  return ss.writePersistedSubagents(storageContext, persisted);
}

export function initializePersistence(context) {
  storageContext = context || null;
  if (storageContext && storageContext.globalStorageUri) {
    et.setDefaultStoragePath(storageContext.globalStorageUri.fsPath);
  }
  persistedSubagents = ss.readPersistedSubagents(storageContext);
  for (var key in persistedSubagents) {
    var saved = persistedSubagents[key];
    if (saved && (saved.status === 'running' || saved.status === 'starting' || saved.status === 'paused' || saved.status === 'pausing' || saved.status === 'waiting')) {
      saved.status = 'interrupted';
      saved.completedAt ||= Date.now();
    }
  }
  ss.writePersistedSubagents(storageContext, persistedSubagents);
}

export function setAgentRunner(runner) {
  agentRunner = typeof runner === 'function' ? runner : null;
}

export function getAgentRunner() {
  return agentRunner;
}

export function configureLimits(options) {
  limits = st.normalizeLimits(options);
  return limits;
}

export function getLimits() {
  return Object.assign({}, limits);
}

export function configureSubagentDefaults(options) {
  var opts = options || {};
  subagentDefaults = {
    provider: opts.provider ? String(opts.provider).trim() : '',
    model: opts.model ? String(opts.model).trim() : ''
  };
  return subagentDefaults;
}

export function getSubagentDefaults() {
  return Object.assign({}, subagentDefaults);
}

export function getSubagent(subagentId, parentSessionId) {
  var sid = parentSessionId || 'default';
  var exact = subagents[sid + ':' + subagentId];
  if (exact && (!exact.parentSessionId || exact.parentSessionId === sid)) return exact;
  for (var key in subagents) {
    var rec = subagents[key];
    if (rec && (rec.agentId === subagentId || (rec.identity && rec.identity.id === subagentId) || rec.sessionId === subagentId)) {
      if (!parentSessionId || rec.parentSessionId === parentSessionId) {
        return rec;
      }
    }
  }
  return null;
}

export function listSubagents(parentSessionId) {
  var sid = parentSessionId || 'default';
  var ids = subagentsByParent[sid] || [];
  var result = [];
  for (var i = 0; i < ids.length; i++) {
    var rec = subagents[sid + ':' + ids[i]];
    if (rec) {
      var liveState = as.getState(rec.sessionId);
      var status = rec.status;
      if (status !== 'paused' && sl.canStop(status)) {
        status = sl.getLifecycleState(liveState);
      }
      var subTrace = rec.trace || et.getActiveTrace(rec.sessionId);
      if (!subTrace) {
        var completed = et.getTraces(rec.sessionId);
        if (completed && completed.length) subTrace = completed[completed.length - 1];
      }
      result.push({
        agentId: rec.agentId,
        id: rec.identity.id,
        name: rec.identity.name,
        role: rec.identity.role,
        task: rec.identity.task,
        execution: rec.identity.execution,
        status: status,
        state: liveState,
        sessionId: rec.sessionId,
        parentSessionId: sid,
        rootSessionId: (rec.identity && rec.identity.rootSessionId) || sid,
        startedAt: rec.startedAt,
        completedAt: rec.completedAt,
        filesModified: mm.getFilesModified(rec.sessionId),
        filesCreated: mm.getFilesCreated(rec.sessionId),
        toolsExecuted: rec.toolsExecuted || 0,
        result: rec.result || null,
        error: rec.error ? (rec.error.message || String(rec.error)) : ((rec.result && rec.result.failure) ? rec.result.failure.message : null),
        trace: subTrace || null,
        diffs: rec.diffs || [],
        provider: rec.provider || (subTrace && subTrace.provider) || (rec.config && rec.config.provider) || '',
        model: rec.model || (subTrace && subTrace.model) || (rec.config && rec.config.model) || ''
      });
    }
  }
  for (var persistedKey in persistedSubagents) {
    var persistedRecord = persistedSubagents[persistedKey];
    if (!persistedRecord || persistedRecord.parentSessionId !== sid) continue;
    if (subagents[sid + ':' + persistedRecord.agentId]?.sessionId === persistedRecord.sessionId) continue;
    var pTrace = persistedRecord.trace || et.getActiveTrace(persistedRecord.sessionId);
    if (!pTrace) {
      var pCompleted = et.getTraces(persistedRecord.sessionId);
      if (pCompleted && pCompleted.length) pTrace = pCompleted[pCompleted.length - 1];
    }
    result.push({
      agentId: persistedRecord.agentId,
      id: persistedRecord.id,
      name: persistedRecord.name,
      role: persistedRecord.role,
      task: persistedRecord.task,
      execution: persistedRecord.execution,
      status: persistedRecord.status,
      state: persistedRecord.status,
      sessionId: persistedRecord.sessionId,
      startedAt: persistedRecord.startedAt,
      completedAt: persistedRecord.completedAt,
      filesModified: [],
      filesCreated: [],
      toolsExecuted: persistedRecord.result && persistedRecord.result.tools_executed || 0,
      result: persistedRecord.result || null,
      error: persistedRecord.error || (persistedRecord.result && persistedRecord.result.failure) || null,
      trace: pTrace || null,
      diffs: persistedRecord.diffs || [],
      provider: persistedRecord.provider || (pTrace && pTrace.provider) || '',
      model: persistedRecord.model || (pTrace && pTrace.model) || '',
      canResume: false,
      canStop: false
    });
  }
  return result;
}

export function getSubagentCountsByParent() {
  var counts = {};
  var seenByParent = {};
  for (var key in subagents) {
    var rec = subagents[key];
    if (!rec || !rec.parentSessionId) continue;
    var pId = rec.parentSessionId;
    var aId = rec.sessionId || rec.agentId || (rec.identity && rec.identity.id) || key;
    if (!seenByParent[pId]) seenByParent[pId] = {};
    if (!seenByParent[pId][aId]) {
      seenByParent[pId][aId] = true;
      counts[pId] = (counts[pId] || 0) + 1;
    }
  }
  for (var pKey in persistedSubagents) {
    var pRec = persistedSubagents[pKey];
    if (!pRec || !pRec.parentSessionId) continue;
    var ppId = pRec.parentSessionId;
    var paId = pRec.sessionId || pRec.agentId || pRec.id || pKey;
    if (!seenByParent[ppId]) seenByParent[ppId] = {};
    if (!seenByParent[ppId][paId]) {
      seenByParent[ppId][paId] = true;
      counts[ppId] = (counts[ppId] || 0) + 1;
    }
  }
  return counts;
}

export function getKnownSubagentSessionIds(parentSessionId) {
  if (!parentSessionId) return [];
  var sid = parentSessionId;
  var sessionIds = [];
  var seen = {};
  var ids = subagentsByParent[sid] || [];
  for (var i = 0; i < ids.length; i++) {
    var rec = subagents[sid + ':' + ids[i]];
    if (rec && rec.sessionId && !seen[rec.sessionId]) {
      seen[rec.sessionId] = true;
      sessionIds.push(rec.sessionId);
    }
  }
  for (var pKey in persistedSubagents) {
    var pRec = persistedSubagents[pKey];
    if (pRec && pRec.parentSessionId === sid && pRec.sessionId && !seen[pRec.sessionId]) {
      seen[pRec.sessionId] = true;
      sessionIds.push(pRec.sessionId);
    }
  }
  return sessionIds;
}

export function getSubagentResult(subagentId, parentSessionId) {
  var rec = getSubagent(subagentId, parentSessionId);
  return rec ? (rec.result || null) : null;
}

export function reconcileOnStartup(parentSessionId) {
  var sid = parentSessionId || null;
  var changed = 0;
  for (var key in subagents) {
    var rec = subagents[key];
    if (!rec) continue;
    if (sid && rec.parentSessionId !== sid) continue;
    if (rec.status === 'running' || rec.status === 'starting' || rec.status === 'paused' || rec.status === 'pausing' || rec.status === 'waiting') {
      // Fence off late runner callbacks before releasing a recovered pause or timeout.
      rec.status = 'interrupted';
      rec.abortController.stopped = true;
      rec.abortController.abort();
      fn.settleSubagent(rec, null, null);
      changed++;
    }
  }
  for (var pKey in persistedSubagents) {
    var pRec = persistedSubagents[pKey];
    if (!pRec) continue;
    if (sid && pRec.parentSessionId !== sid) continue;
    if (pRec.status === 'running' || pRec.status === 'starting' || pRec.status === 'paused' || pRec.status === 'pausing' || pRec.status === 'waiting') {
      pRec.status = 'interrupted';
      pRec.completedAt = pRec.completedAt || Date.now();
      changed++;
    }
  }
  if (changed > 0 && storageContext && storageContext.globalState) {
    ss.writePersistedSubagents(storageContext, persistedSubagents);
  }
  return listSubagents(parentSessionId || 'default');
}
