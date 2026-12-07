// directTerminalService.js
// Executes direct terminal command requests from webview UI via terminalManager.
// Pure functions, traditional function declarations only.

import * as tm from '../../tools/terminalManager.js';
import * as wc from '../../context/workspace/workspaceContext.js';

// ==========================================
// DIRECT TERMINAL EXECUTION
// ==========================================

export function runDirectTerminalCommand(cmdText, sessionId) {
  if (!String(cmdText || '').trim()) return;
  var wsPath = wc.getWorkspaceFolder();
  var resolvedSession = sessionId || 'default';
  tm.executeCommand(String(cmdText), 30, false, undefined, resolvedSession, wsPath).catch(function onRunTermErr(err) {
    console.error('[TERMINAL] Direct runInTerminal error:', err ? err.message : err);
  });
}
