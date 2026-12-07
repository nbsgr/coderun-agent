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
var MAX_COMPLETED_RUN_CACHE = 40;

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

export function clearTraces(sessionId) {
  if (sessionId) {
    delete activeTracesBySession[sessionId];
    delete completedTracesBySession[sessionId];
  } else {
    activeTracesBySession = {};
    completedTracesBySession = {};
    completedRunSnapshotCache = {};
  }
}
