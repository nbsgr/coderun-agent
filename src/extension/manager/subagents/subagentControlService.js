// subagentControlService.js
// Queries subagents with merged traces and controls pause/resume/stop lifecycle actions.
// Pure functions, traditional function declarations only.

import * as mt from './mergeChildTrace.js';
import * as sr from './subagentRegistry.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as cj from '../../repository/subagents/readChildJournals.js';
import * as rs from './restoreChildSession.js';
import * as et from '../../execution/executionTrace.js';

// ==========================================
// SUBAGENT QUERY & LIFECYCLE CONTROL
// ==========================================

var pendingReads = new Map();

// Share concurrent dashboard and trace requests. A later request always observes a new snapshot.
export async function listSubagentsWithTraces(sessionId, extensionContext) {
  extensionContext ||= sr.getStorageContext();
  var key = JSON.stringify([extensionContext?.globalStorageUri?.fsPath, sessionId]);
  if (pendingReads.has(key)) return pendingReads.get(key);
  var request = loadSessions(sessionId, extensionContext);
  pendingReads.set(key, request);
  try {
    return await request;
  } finally {
    pendingReads.delete(key);
  }
}

async function loadSessions(sessionId, extensionContext) {
  var journals = await cj.readChildJournals(extensionContext, sessionId);
  var records = new Map();
  var traces = new Map();
  for (var row of sb.listSubagents(sessionId)) {
    var current = sr.getRegistryState().subagents[sessionId + ':' + row.agentId];
    if (current?.sessionId !== row.sessionId) current = null;
    if (current?.durable && !current.committed) {
      try {
        await current.durable;
      } catch (error) {
        console.error('[SUBAGENT] Pending child storage failed', row.sessionId, error.message);
        row.error = error.message;
        row.status = 'interrupted';
        row.persistenceFailed = true;
      }
    }
    records.set(row.sessionId, row);
  }
  for (var trace of et.getSubagentTraces(sessionId)) traces.set(trace.sessionId, trace);
  var ids = new Set([...records.keys(), ...journals.keys(), ...traces.keys()]);
  if (extensionContext?.globalStorageUri) {
    var disk = await et.loadSubagentTracesFromDisk(extensionContext.globalStorageUri.fsPath, sessionId, Array.from(ids));
    for (var item of disk) {
      if (!item.sessionId || item.parentSessionId !== sessionId) continue;
      ids.add(item.sessionId);
      traces.set(item.sessionId, mt.mergeChildTrace(traces.get(item.sessionId), item));
    }
  }
  var restored = [];
  for (var sid of ids) {
    var saved = records.get(sid);
    if (saved?.persistenceFailed) {
      // Reflect storage failure across both tabs without mutating the live result.
      saved.state = saved.status;
      saved.result = Object.assign({}, saved.result, { success: false, status: saved.status, persistenceFailed: true });
      saved.trace = Object.assign({}, traces.get(sid), saved.trace, { sessionId: sid, parentSessionId: sessionId,
        status: saved.status, persistenceFailed: true, error: saved.error });
      restored.push(saved);
      continue;
    }
    if (saved && !saved.completedAt && ['running', 'starting', 'paused', 'waiting', 'pausing'].includes(saved.status)) {
      restored.push(saved);
      continue;
    }
    restored.push(rs.restoreChildSession(sessionId, sid, journals.get(sid) || [], saved, traces.get(sid)));
  }
  return restored;
}

export async function pauseSubagentById(agentId, sessionId) {
  await sb.pauseSubagent(agentId, sessionId);
}

export async function resumeSubagentById(agentId, sessionId) {
  await sb.resumeSubagent(agentId, sessionId);
}

export async function stopSubagentById(agentId, sessionId, reason) {
  await sb.stopSubagent(agentId, sessionId, reason);
}
