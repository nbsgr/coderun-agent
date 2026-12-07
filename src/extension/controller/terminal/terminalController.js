// terminalController.js
// Pure controller routing direct webview terminal commands to directTerminalService.
// Pure functions, traditional function declarations only.

import * as dt from '../../manager/terminal/directTerminalService.js';

// ==========================================
// DIRECT TERMINAL CONTROLLER
// ==========================================

export function handleRunInTerminal(message) {
  if (!message || typeof message !== 'object') return;
  var cmdText = message.text || message.command || '';
  var sessionId = message.sessionId || message.conversationId || 'default';
  dt.runDirectTerminalCommand(cmdText, sessionId);
}
