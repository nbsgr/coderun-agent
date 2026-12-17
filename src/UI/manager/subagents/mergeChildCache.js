// ==========================================
// MERGE RESTORED SUBAGENTS BY IMMUTABLE SESSION ID
// ==========================================
import * as ce from './combineChildEvidence.js';
import * as sh from './subagentSessionHelpers.js';
import * as pt from './preferChildTrace.js';
import * as mc from './matchesChildSession.js';

// Never use a timestamp alone to replace a complete child with a sparse snapshot.
export function mergeChildCache(sessionId, isList, incoming, snapshot) {
  if (!Array.isArray(incoming)) throw new Error('Invalid child response');
  var key = (isList ? 'coderun_subagents_' : 'coderun_subagent_traces_') + sessionId;
  var rows = JSON.parse(sh.readDashboardSubagentStorage(key) || '[]');
  // Most rows carry immutable session IDs. Reserve scanning for old records.
  var positions = new Map();
  var legacy = false;
  for (var [offset, saved] of rows.entries()) {
    if (saved.sessionId) positions.set(saved.sessionId, offset);
    else legacy = true;
  }
  var seen = new Set();
  for (var entry of incoming) {
    if (!entry || (entry.parentSessionId && entry.parentSessionId !== sessionId)) continue;
    var index = positions.get(entry.sessionId) ?? -1;
    var scan = index < 0 && (legacy || !entry.sessionId);
    for (var position = 0; scan && position < rows.length; position++) {
      var current = rows[position];
      if (isList ? mc.matchesChildSession(current, entry) : sameTrace(current, entry)) {
        index = position;
        break;
      }
    }
    if (index < 0) index = rows.push(entry) - 1;
    else rows[index] = mergeRow(rows[index], entry);
    if (entry.sessionId) positions.set(entry.sessionId, index);
    else legacy = true;
    seen.add(rows[index]);
  }
  if (snapshot) {
    var fresh = [];
    for (var row of rows) {
      if (seen.has(row)) fresh.push(row);
    }
    rows = fresh;
  }
  sh.writeDashboardSubagentStorage(key, JSON.stringify(rows));
}

function sameTrace(current, incoming) {
  if (current.sessionId && incoming.sessionId) return current.sessionId === incoming.sessionId;
  return Boolean(current.id && current.id === incoming.id);
}

function mergeRow(previous, incoming) {
  var keep = pt.preferChildTrace(incoming.trace || incoming, previous.trace || previous, incoming.status);
  if (incoming.persistenceFailed) keep = false;
  var merged = keep ? ce.combineChildEvidence(incoming, previous) : ce.combineChildEvidence(previous, incoming);
  // Diff approvals are independent of the execution snapshot.
  var diffs = new Map();
  for (var item of [...(previous.diffs || []), ...(incoming.diffs || [])]) {
    var old = diffs.get(item.id);
    var diff = Object.assign({}, old, item);
    if (old?.status && item.status === 'pending') diff.status = old.status;
    diffs.set(item.id, diff);
  }
  if (diffs.size) merged.diffs = Array.from(diffs.values());
  return merged;
}
