// subagentControlService.js
// Queries subagents with merged traces and controls pause/resume/stop lifecycle actions.
// Pure functions, traditional function declarations only.

import * as sb from '../../agents/subagents/subagentManager.js';
import * as cj from '../../repository/subagents/readChildJournals.js';
import * as rs from './restoreChildSession.js';
import * as et from '../../execution/executionTrace.js';

// ==========================================
// SUBAGENT QUERY & LIFECYCLE CONTROL
// ==========================================

export async function listSubagentsWithTraces(sessionId, extensionContext) {
  var journals = await cj.readChildJournals(extensionContext, sessionId);
  var records = new Map();
  var traces = new Map();
  for (var row of sb.listSubagents(sessionId)) records.set(row.sessionId, row);
  for (var trace of et.getSubagentTraces(sessionId)) traces.set(trace.sessionId, trace);
  var ids = new Set([...records.keys(), ...journals.keys(), ...traces.keys()]);
  if (extensionContext?.globalStorageUri) {
    var disk = await et.loadSubagentTracesFromDisk(extensionContext.globalStorageUri.fsPath, sessionId, Array.from(ids));
    for (var item of disk) {
      if (!item.sessionId || item.parentSessionId !== sessionId) continue;
      ids.add(item.sessionId);
      if (!traces.has(item.sessionId) || item.completedAt) traces.set(item.sessionId, item);
    }
  }
  var restored = [];
  for (var sid of ids) {
    var saved = records.get(sid);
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
