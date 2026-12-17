// subagentStorage.js
// Persists and updates per-session subagent records, diffs, and checkpoint undo status.
// Pure functions, traditional function declarations only.

// ==========================================
// SUBAGENT STORAGE & HTML ESCAPING HELPERS
// ==========================================
import * as pt from './preferChildTrace.js';

export function escHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function escapeAttrVal(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(String(value == null ? '' : value));
  }
  return String(value == null ? '' : value).replace(/["\\]/g, '\\$&');
}

var _subagentMemoryStorage = {};
var _subagentMemoryDirty = {};

function getSharedMemStore() {
  if (typeof window !== 'undefined') {
    if (!window._coderunSubagentMemStore) window._coderunSubagentMemStore = {};
    if (!window._coderunSubagentMemDirty) window._coderunSubagentMemDirty = {};
    return {
      data: window._coderunSubagentMemStore,
      dirty: window._coderunSubagentMemDirty
    };
  }
  return {
    data: _subagentMemoryStorage,
    dirty: _subagentMemoryDirty
  };
}

export function getStorageItem(key) {
  var store = getSharedMemStore();
  if (store.dirty[key]) {
    return store.data[key] || null;
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
      var stored = localStorage.getItem(key);
      if (stored !== null && stored !== undefined) {
        return stored;
      }
    }
  } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  return store.data[key] || null;
}

export function setStorageItem(key, val) {
  var strVal = String(val);
  var store = getSharedMemStore();
  store.data[key] = strVal;
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
      localStorage.setItem(key, strVal);
      delete store.dirty[key];
      return;
    }
  } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  store.dirty[key] = true;
}

export function getSubagentListForSession(sessionId) {
  if (!sessionId) return [];
  var list = [];
  try {
    var raw = getStorageItem('coderun_subagents_' + sessionId);
    if (raw) {
      list = JSON.parse(raw);
    }
  } catch (_) {
    list = [];
  }
  if (!Array.isArray(list)) list = [];

  // Also inspect any subagent traces stored for this session
  var subTraces = [];
  try {
    var rawTraces = getStorageItem('coderun_subagent_traces_' + sessionId);
    if (rawTraces) {
      subTraces = JSON.parse(rawTraces);
    }
  } catch (_) {
    subTraces = [];
  }
  if (Array.isArray(subTraces)) {
    for (var t = 0; t < subTraces.length; t++) {
      var tr = subTraces[t];
      var found = false;
      for (var l = 0; l < list.length; l++) {
        if (tr.sessionId && list[l].sessionId ? list[l].sessionId === tr.sessionId :
            tr.agentId && (list[l].agentId === tr.agentId || list[l].id === tr.agentId)) {
          found = true;
          // Merge trace steps & thinking into subagent object
          if (!pt.preferChildTrace(list[l].trace, tr, list[l].status)) break;
          list[l].trace = tr;
          if (tr.status && list[l].status !== 'paused') {
            list[l].status = tr.status;
          }
          break;
        }
      }
      if (!found && tr.agentId) {
        list.push({
          agentId: tr.agentId,
          id: tr.id || tr.agentId,
          name: tr.name || tr.agentId,
          role: tr.role || 'coder',
          status: tr.status || 'completed',
          task: tr.task || (tr.user && tr.user.query) || '',
          sessionId: tr.sessionId || '',
          startedAt: tr.startedAt,
          completedAt: tr.completedAt,
          trace: tr
        });
      }
    }
  }

  return list;
}

export function saveSubagentListForSession(sessionId, list) {
  if (!sessionId) return;
  try {
    setStorageItem('coderun_subagents_' + sessionId, JSON.stringify(list || []));
  } catch (_) {
    // Intentionally ignore storage write errors
  }
}

export function saveSubagentsToLocalStorage(sessionId, list) {
  return saveSubagentListForSession(sessionId, list);
}

export function updateSubagentDiffStatus(sessionId, diffId, status) {
  if (!diffId) return;
  try {
    var normStatus = (status === 'accepted' || status === 'applied') ? 'approved' : status;
    var sessionKeys = [];
    if (sessionId) {
      sessionKeys.push('coderun_subagents_' + sessionId);
      sessionKeys.push('coderun_subagent_traces_' + sessionId);
    }
    if (typeof localStorage !== 'undefined') {
      for (var k = 0; k < localStorage.length; k++) {
        var key = localStorage.key(k);
        if (key && (key.indexOf('coderun_subagents_') === 0 || key.indexOf('coderun_subagent_traces_') === 0)) {
          if (sessionKeys.indexOf(key) === -1) {
            sessionKeys.push(key);
          }
        }
      }
    }
    for (var mKey in _subagentMemoryStorage) {
      if (mKey.indexOf('coderun_subagents_') === 0 || mKey.indexOf('coderun_subagent_traces_') === 0) {
        if (sessionKeys.indexOf(mKey) === -1) {
          sessionKeys.push(mKey);
        }
      }
    }

    for (var s = 0; s < sessionKeys.length; s++) {
      var storageKey = sessionKeys[s];
      var raw = getStorageItem(storageKey);
      if (!raw) continue;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      var changed = false;

      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item && item.diffs && Array.isArray(item.diffs)) {
          for (var d = 0; d < item.diffs.length; d++) {
            if (item.diffs[d] && item.diffs[d].id === diffId) {
              item.diffs[d].status = normStatus;
              changed = true;
            }
          }
        }
        if (item && item.trace && item.trace.diffs && Array.isArray(item.trace.diffs)) {
          for (var td = 0; td < item.trace.diffs.length; td++) {
            if (item.trace.diffs[td] && item.trace.diffs[td].id === diffId) {
              item.trace.diffs[td].status = normStatus;
              changed = true;
            }
          }
        }
      }

      if (changed) {
        setStorageItem(storageKey, JSON.stringify(list));
      }
    }
  } catch (_) {
    // Intentionally ignore storage write errors
  }
}
if (typeof window !== 'undefined' && !window.updateSubagentDiffStatus) {
  window.updateSubagentDiffStatus = updateSubagentDiffStatus;
}

export function markSubagentCheckpointUndone(filePath, checkpointId) {
  try {
    var normFile = String(filePath || '').replace(/\\/g, '/').toLowerCase();
    var sessionKeys = [];
    if (typeof localStorage !== 'undefined' && localStorage) {
      for (var k = 0; k < localStorage.length; k++) {
        var key = localStorage.key(k);
        if (key && (key.indexOf('coderun_subagents_') === 0 || key.indexOf('coderun_subagent_traces_') === 0)) {
          if (sessionKeys.indexOf(key) === -1) {
            sessionKeys.push(key);
          }
        }
      }
    }
    for (var mKey in _subagentMemoryStorage) {
      if (mKey.indexOf('coderun_subagents_') === 0 || mKey.indexOf('coderun_subagent_traces_') === 0) {
        if (sessionKeys.indexOf(mKey) === -1) {
          sessionKeys.push(mKey);
        }
      }
    }

    for (var s = 0; s < sessionKeys.length; s++) {
      var storageKey = sessionKeys[s];
      var raw = getStorageItem(storageKey);
      if (!raw) continue;
      var list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      var changed = false;

      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item) continue;
        if (item.diffs && Array.isArray(item.diffs)) {
          for (var d = 0; d < item.diffs.length; d++) {
            var df = item.diffs[d];
            if (!df) continue;
            var dfFile = String(df.file_path || '').replace(/\\/g, '/').toLowerCase();
            if ((checkpointId && df.checkpointId === checkpointId) || (normFile && dfFile && (dfFile === normFile || normFile.endsWith(dfFile) || dfFile.endsWith(normFile)))) {
              df.undone = true;
              df.restored = true;
              df.status = 'restored';
              changed = true;
            }
          }
        }
        if (item.trace && item.trace.diffs && Array.isArray(item.trace.diffs)) {
          for (var td = 0; td < item.trace.diffs.length; td++) {
            var tdf = item.trace.diffs[td];
            if (!tdf) continue;
            var tdfFile = String(tdf.file_path || '').replace(/\\/g, '/').toLowerCase();
            if ((checkpointId && tdf.checkpointId === checkpointId) || (normFile && tdfFile && (tdfFile === normFile || normFile.endsWith(tdfFile) || tdfFile.endsWith(normFile)))) {
              tdf.undone = true;
              tdf.restored = true;
              tdf.status = 'restored';
              changed = true;
            }
          }
        }
        var traceSteps = (item && item.trace && item.trace.steps) || (item && item.steps) || [];
        if (Array.isArray(traceSteps)) {
          for (var st = 0; st < traceSteps.length; st++) {
            var stObj = traceSteps[st];
            var stTools = (stObj && (stObj.toolCalls || stObj.tools)) || [];
            if (Array.isArray(stTools)) {
              for (var stc = 0; stc < stTools.length; stc++) {
                var toolCallItem = stTools[stc];
                if (!toolCallItem) continue;
                var tciFile = String(toolCallItem.filePath || (toolCallItem.input && (toolCallItem.input.file_path || toolCallItem.input.folder_path)) || '').replace(/\\/g, '/').toLowerCase();
                if ((checkpointId && toolCallItem.checkpointId === checkpointId) || (normFile && tciFile && (tciFile === normFile || normFile.endsWith(tciFile) || tciFile.endsWith(normFile)))) {
                  toolCallItem.undone = true;
                  toolCallItem.restored = true;
                  changed = true;
                }
              }
            }
          }
        }
      }

      if (changed) {
        setStorageItem(storageKey, JSON.stringify(list));
      }
    }
  } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
}
if (typeof window !== 'undefined' && !window.markSubagentCheckpointUndone) {
  window.markSubagentCheckpointUndone = markSubagentCheckpointUndone;
}
