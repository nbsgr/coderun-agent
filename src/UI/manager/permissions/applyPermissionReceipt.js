// ==========================================
// SETTLE ONLY HOST CONFIRMED PERMISSION CARDS
// ==========================================
import * as pr from './permissionCardRenderer.js';

export function applyPermissionReceipt(message, registry) {
  for (var chat of Object.values(registry || {})) {
    for (var item of chat?.permissionQueue || []) {
      if (!item.requestId || item.requestId !== message.requestId ||
          item.ownerSessionId !== message.sessionId || item.toolCallId !== message.toolCallId) continue;
      if (message.rejected) {
        delete item.submitted;
        pr.updateAgentControlsPanel(chat);
        window.webviewAlert?.('Permission decision rejected. Check the pending request.');
        return;
      }
      var always = item.submitted?.startsWith('always-');
      var label = message.approved ? (always ? '✓ Always Allowed' : '✓ Allowed')
        : (item.submitted === 'always-deny' ? '✗ Always Denied' : '✗ Denied or cancelled');
      var decision = message.approved ? (always ? 'always-allow' : 'allow')
        : (item.submitted === 'always-deny' ? 'always-deny' : 'deny');
      pr.settlePendingPermissionById(chat, item.requestId, label, item.ownerSessionId, decision);
      return;
    }
  }
}
