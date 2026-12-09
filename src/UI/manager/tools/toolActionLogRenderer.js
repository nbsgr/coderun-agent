// ==========================================
// PERSISTED TOOL ACTION LOG RENDERER
// ==========================================

import * as cx from '../chats/chatContextState.js';

// Restore persisted action progress lines (e.g. "Invoking MCP tool...") into a tool card or actions container
export function restoreToolActionLog(cardOrActionsEl, actionLog) {
  if (!cardOrActionsEl || !Array.isArray(actionLog) || actionLog.length === 0) return;
  var actionsContainer = (cardOrActionsEl.className && String(cardOrActionsEl.className).indexOf('cr-tool-card-actions') !== -1)
    ? cardOrActionsEl
    : (typeof cardOrActionsEl.querySelector === 'function' ? cardOrActionsEl.querySelector('.cr-tool-card-actions') : null);
  if (!actionsContainer) return;

  actionsContainer.style.display = 'block';
  for (var i = 0; i < actionLog.length; i++) {
    var entry = actionLog[i];
    if (!entry) continue;
    var msg = entry.message || entry.action || '';
    if (!msg) continue;
    var line = cx.mk('div', 'cr-tool-card-action-line');
    line.innerHTML = '<span style="color:#d29922;margin-right:6px;">▶</span>' + cx.esc(msg);
    actionsContainer.appendChild(line);
  }
}
