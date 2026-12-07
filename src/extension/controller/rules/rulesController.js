// rulesController.js
// Pure controller routing loadRules and saveRules IPC messages to rulesService.
// Pure functions, traditional function declarations only.

import * as rs from '../../manager/rules/rulesService.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// AGENT RULES CONTROLLER
// ==========================================

export async function handleLoadRules(message, webview) {
  var payload = await rs.loadAllRulesPayload();
  wr.postWebviewMessage(webview, payload, '[RULES]');
}

export async function handleSaveRules(message, webview) {
  if (!message || typeof message !== 'object') return;
  var resultPayload = await rs.saveRulesByLevel(message.level, message.content);
  wr.postWebviewMessage(webview, resultPayload, '[RULES]');
}
