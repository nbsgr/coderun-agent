// ==========================================
// LIVE CONVERSATION RUNTIME STATUS HOOKS
// ==========================================

import * as sb from '../../agents/subagents/subagentManager.js';
import * as ss from '../terminal/sessionStore.js';
import * as cr from './chatAgentRunner.js';

// Build read-only live-state lookup hooks to distinguish genuinely running tasks from dead reload orphans
export function getLiveConversationHooks() {
  return {
    isConversationActive: function checkConversationActive(convId) {
      return Boolean(convId && cr.isSessionRunning && cr.isSessionRunning(convId));
    },
    isSubagentLive: function checkSubagentLive(subagentId, convId) {
      if (!subagentId || typeof sb.getSubagent !== 'function') return false;
      var rec = sb.getSubagent(subagentId, convId || 'default');
      if (!rec) return false;
      var s = String(rec.status || '').toLowerCase();
      return s === 'running' || s === 'pending' || s === 'waiting';
    },
    isTerminalTaskLive: function checkTerminalTaskLive(convId, taskId, isBackground) {
      var sessionsMap = typeof ss.getAllSessions === 'function' ? ss.getAllSessions() : null;
      var sid = convId || 'default';
      if (sessionsMap && !sessionsMap[sid]) {
        return false;
      }
      var sess = typeof ss.getSession === 'function' ? ss.getSession(sid) : null;
      if (!sess) return false;
      if (taskId) {
        var bgTask = sess.backgroundTasks && sess.backgroundTasks[taskId];
        if (!bgTask) return false;
        return bgTask.status === 'running' || bgTask.status === 'submitted_to_terminal';
      }
      if (isBackground) {
        if (sess.backgroundTasks) {
          for (var k in sess.backgroundTasks) {
            if (sess.backgroundTasks[k] && sess.backgroundTasks[k].status === 'running') {
              return true;
            }
          }
        }
        return false;
      }
      return Boolean(sess.activeExecId || sess.activeChildProcess || sess.lastSessionActive);
    }
  };
}
