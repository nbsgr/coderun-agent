// traceQueryService.js
// Merges in-memory and disk execution traces for chats and subagents and persists trace snapshots.
// Pure functions, traditional function declarations only.

import * as et from '../../execution/executionTrace.js';
import * as sc from '../subagents/subagentControlService.js';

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
  var children = await sc.listSubagentsWithTraces(sessionId, extensionContext);
  var traces = [];
  for (var child of children) {
    if (child.trace) traces.push(child.trace);
  }
  return traces;
}
