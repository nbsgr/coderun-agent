// traceQueryService.js
// Merges in-memory and disk execution traces for chats and subagents and persists trace snapshots.
// Pure functions, traditional function declarations only.

import * as et from '../../execution/executionTrace.js';
import * as sb from '../../agents/subagents/subagentManager.js';

// ==========================================
// TRACE QUERY & PERSISTENCE SERVICE
// ==========================================

export async function saveTraceSnapshot(sessionId, extensionContext) {
  if (sessionId && extensionContext && extensionContext.globalStorageUri) {
    try {
      await et.saveTraceToDisk(extensionContext.globalStorageUri.fsPath, sessionId);
    } catch (e) {
      console.warn('[TRACES] Failed to save trace to disk:', e ? e.message : e);
    }
  }
}

export async function querySessionTraces(sessionId, extensionContext) {
  var inMemTraces = et.getTraces(sessionId) || [];
  var activeTr = et.getActiveTrace(sessionId);
  var mergedTraces = [];
  var seenIds = {};

  for (var mi = 0; mi < inMemTraces.length; mi++) {
    if (inMemTraces[mi] && inMemTraces[mi].id) {
      seenIds[inMemTraces[mi].id] = true;
      mergedTraces.push(inMemTraces[mi]);
    }
  }
  if (activeTr && activeTr.id && !seenIds[activeTr.id]) {
    seenIds[activeTr.id] = true;
    mergedTraces.push(activeTr);
  }

  if (extensionContext && extensionContext.globalStorageUri) {
    var diskTraces = await et.loadTracesFromDisk(extensionContext.globalStorageUri.fsPath, sessionId);
    for (var di = 0; di < diskTraces.length; di++) {
      var dt = diskTraces[di];
      if (dt && dt.id) {
        if (!seenIds[dt.id]) {
          seenIds[dt.id] = true;
          mergedTraces.push(dt);
        } else {
          for (var mti = 0; mti < mergedTraces.length; mti++) {
            if (mergedTraces[mti].id === dt.id && (!mergedTraces[mti].steps || !mergedTraces[mti].steps.length)) {
              mergedTraces[mti] = dt;
            }
          }
        }
      }
    }
  }
  return mergedTraces;
}

export async function querySubagentTraces(sessionId, extensionContext) {
  var subTraces = et.getSubagentTraces(sessionId) || [];
  var subs = sb.listSubagents ? sb.listSubagents(sessionId) : [];
  for (var r = 0; r < subs.length; r++) {
    if (subs[r] && subs[r].trace) {
      var found = false;
      for (var s = 0; s < subTraces.length; s++) {
        if (subTraces[s].id === subs[r].trace.id || (subs[r].agentId && subTraces[s].agentId === subs[r].agentId)) {
          found = true;
          break;
        }
      }
      if (!found) subTraces.push(subs[r].trace);
    }
  }
  var knownSubSessionIds = sb.getKnownSubagentSessionIds ? sb.getKnownSubagentSessionIds(sessionId) : null;
  if (extensionContext && extensionContext.globalStorageUri) {
    var diskSubTraces = await et.loadSubagentTracesFromDisk(extensionContext.globalStorageUri.fsPath, sessionId, knownSubSessionIds);
    for (var dti = 0; dti < diskSubTraces.length; dti++) {
      var diskTrace = diskSubTraces[dti];
      var alreadyLoaded = false;
      for (var sti = 0; sti < subTraces.length; sti++) {
        if (subTraces[sti].id === diskTrace.id) {
          subTraces[sti] = diskTrace;
          alreadyLoaded = true;
          break;
        }
      }
      if (!alreadyLoaded) subTraces.push(diskTrace);
    }
  }
  return subTraces;
}
