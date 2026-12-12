// traceStore.js
// Manages in-memory active/completed execution traces, storage path config, snapshot cache, and getters.
// Pure functions, traditional function declarations only.

// ==========================================
// IN-MEMORY EXECUTION TRACE STATE
// ==========================================

var activeTracesBySession = {};
var completedTracesBySession = {};
var defaultStoragePath = null;
var completedRunSnapshotCache = {};
var flushedSessionTouchOrder = [];
var MAX_COMPLETED_RUN_CACHE = 40;
export var MAX_COMPLETED_TRACES_PER_SESSION = 5;
export var MAX_COMPLETED_TRACE_SESSIONS = 12;

export function getStateRefs() {
  return {
    activeTracesBySession: activeTracesBySession,
    completedTracesBySession: completedTracesBySession
  };
}

export function setDefaultStoragePath(storagePath) {
  defaultStoragePath = storagePath || null;
}

export function setStoragePath(storagePath) {
  defaultStoragePath = storagePath || null;
}

export function getDefaultStoragePath() {
  return defaultStoragePath;
}

export function getCompletedRunSnapshot(cacheKey) {
  return completedRunSnapshotCache[cacheKey] || null;
}

export function cacheCompletedRunSnapshot(cacheKey, snapshot) {
  var keys = Object.keys(completedRunSnapshotCache);
  if (keys.length >= MAX_COMPLETED_RUN_CACHE) {
    delete completedRunSnapshotCache[keys[0]];
  }
  completedRunSnapshotCache[cacheKey] = snapshot;
}

export function getActiveTrace(sessionId) {
  if (!sessionId) {
    var keys = Object.keys(activeTracesBySession);
    if (keys.length) return activeTracesBySession[keys[keys.length - 1]];
    return null;
  }
  return activeTracesBySession[sessionId] || null;
}

export function getTraces(sessionId) {
  if (!sessionId) return [];
  return completedTracesBySession[sessionId] || [];
}

export function getSubagentTraces(parentSessionId) {
  if (!parentSessionId) return [];
  var result = [];
  var seenIds = {};
  var keys = Object.keys(completedTracesBySession);
  for (var k = 0; k < keys.length; k++) {
    var sessionTraces = completedTracesBySession[keys[k]] || [];
    for (var i = 0; i < sessionTraces.length; i++) {
      var t = sessionTraces[i];
      if (t.parentSessionId === parentSessionId && !seenIds[t.id]) {
        seenIds[t.id] = true;
        result.push(t);
      }
    }
  }
  var activeKeys = Object.keys(activeTracesBySession);
  for (var a = 0; a < activeKeys.length; a++) {
    var act = activeTracesBySession[activeKeys[a]];
    if (act && act.parentSessionId === parentSessionId && !seenIds[act.id]) {
      seenIds[act.id] = true;
      result.push(act);
    }
  }
  return result;
}

function touchFlushedSessionOrder(sessionId) {
  var idx = flushedSessionTouchOrder.indexOf(sessionId);
  if (idx !== -1) {
    flushedSessionTouchOrder.splice(idx, 1);
  }
  flushedSessionTouchOrder.push(sessionId);
}

// Evict excess completed runs ONLY when disk persistence succeeded for those run IDs
export function evictFlushedCompletedTraces(sessionId, persistedIds) {
  if (!sessionId || !persistedIds) return 0;
  var evicted = 0;
  var list = completedTracesBySession[sessionId];
  if (Array.isArray(list) && list.length > MAX_COMPLETED_TRACES_PER_SESSION) {
    var excess = list.length - MAX_COMPLETED_TRACES_PER_SESSION;
    var kept = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (evicted < excess && item && item.id && persistedIds[item.id] && item.completedAt) {
        evicted += 1;
        continue;
      }
      kept.push(item);
    }
    completedTracesBySession[sessionId] = kept;
  }

  touchFlushedSessionOrder(sessionId);
  while (flushedSessionTouchOrder.length > MAX_COMPLETED_TRACE_SESSIONS) {
    var candidateSid = flushedSessionTouchOrder[0];
    if (candidateSid === sessionId || activeTracesBySession[candidateSid]) {
      break;
    }
    flushedSessionTouchOrder.shift();
    if (Array.isArray(completedTracesBySession[candidateSid])) {
      evicted += completedTracesBySession[candidateSid].length;
      delete completedTracesBySession[candidateSid];
    }
  }
  return evicted;
}

export function clearTraces(sessionId) {
  if (sessionId) {
    delete activeTracesBySession[sessionId];
    delete completedTracesBySession[sessionId];
    var touchIdx = flushedSessionTouchOrder.indexOf(sessionId);
    if (touchIdx !== -1) flushedSessionTouchOrder.splice(touchIdx, 1);
  } else {
    activeTracesBySession = {};
    completedTracesBySession = {};
    completedRunSnapshotCache = {};
    flushedSessionTouchOrder = [];
  }
}
