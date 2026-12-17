// subagentSessionHelpers.js
// Formatting and session-merging lookup helpers shared across subagent and trace views.
// Pure functions, traditional function declarations only.

// ==========================================
// DASHBOARD SUBAGENT SESSION HELPERS
// ==========================================
import * as pt from './preferChildTrace.js';

var fallbackSubagentMemData = {};
var fallbackSubagentMemDirty = {};

export function compareByStartedAt(a, b) {
  var ta = (a && a.startedAt) || 0;
  var tb = (b && b.startedAt) || 0;
  return ta - tb;
}

export function truncateStr(str, maxLen) {
  if (!str) return '';
  str = String(str).replace(/[\r\n]+/g, ' ').trim();
  if (str.length <= maxLen) return str;
  return str.substring(0, maxLen - 3) + '...';
}

export function formatSubagentRole(role) {
  var r = String(role || 'coder').toLowerCase();
  if (r === 'architect') return 'ARCHITECT';
  if (r === 'reviewer') return 'REVIEWER';
  if (r === 'debugger') return 'DEBUGGER';
  if (r === 'researcher') return 'RESEARCHER';
  return 'CODER';
}

export function formatSubagentStatus(status) {
  var s = String(status || 'pending').toLowerCase();
  if (s === 'running') return 'RUNNING';
  if (s === 'pausing') return 'PAUSING';
  if (s === 'paused') return 'PAUSED';
  if (s === 'completed') return 'COMPLETED';
  if (s === 'failed') return 'FAILED';
  if (['stopped', 'cancelled', 'interrupted', 'max_iterations'].includes(s)) return s.toUpperCase();
  return 'PENDING';
}

export function getSubagentsForCurrentSession(sessionId) {
  if (!sessionId) return [];
  var list = [];
  try {
    var raw = readDashboardSubagentStorage('coderun_subagents_' + sessionId);
    if (raw) {
      list = JSON.parse(raw);
    }
  } catch (parseErr) {
    console.debug('[DASHBOARD] Non-fatal subagents parse error:', parseErr ? parseErr.message : parseErr);
    list = [];
  }
  if (!Array.isArray(list)) list = [];

  var subTraces = [];
  try {
    var rawTraces = readDashboardSubagentStorage('coderun_subagent_traces_' + sessionId);
    if (rawTraces) {
      subTraces = JSON.parse(rawTraces);
    }
  } catch (parseTrErr) {
    console.debug('[DASHBOARD] Non-fatal subagent traces parse error:', parseTrErr ? parseTrErr.message : parseTrErr);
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
          if (!pt.preferChildTrace(list[l].trace, tr, list[l].status)) break;
          list[l].trace = tr;
          if (!list[l].name && tr.name) {
            list[l].name = tr.name;
          }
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

export function readDashboardSubagentStorage(key) {
  if (typeof window !== 'undefined' && window.SubagentPanel && typeof window.SubagentPanel.getStorageItem === 'function') {
    return window.SubagentPanel.getStorageItem(key);
  }
  if (fallbackSubagentMemDirty[key]) {
    return fallbackSubagentMemData[key] || null;
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
      var val = localStorage.getItem(key);
      if (val !== null && val !== undefined) return val;
    }
  } catch (readErr) {
    console.debug('[DASHBOARD] Non-fatal subagent storage read fallback:', readErr ? readErr.message : readErr);
  }
  return fallbackSubagentMemData[key] || null;
}

export function writeDashboardSubagentStorage(key, val) {
  var strVal = String(val);
  if (typeof window !== 'undefined' && window.SubagentPanel && typeof window.SubagentPanel.setStorageItem === 'function') {
    window.SubagentPanel.setStorageItem(key, strVal);
    return;
  }
  fallbackSubagentMemData[key] = strVal;
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
      localStorage.setItem(key, strVal);
      delete fallbackSubagentMemDirty[key];
      return;
    }
  } catch (writeErr) {
    console.debug('[DASHBOARD] Non-fatal subagent storage write fallback:', writeErr ? writeErr.message : writeErr);
  }
  fallbackSubagentMemDirty[key] = true;
}
