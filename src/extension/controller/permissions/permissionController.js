import * as wm from '../../manager/agent/workModes.js';
import * as et from '../../execution/executionTrace.js';
// permissionController.js
// Pure controller routing permission prompt, decision, and reset requests.
// Pure functions, traditional function declarations only.

import * as pc from '../../manager/permissions/permissionCoordinator.js';

// ==========================================
// PERMISSIONS CONTROLLER
// ==========================================

import * as modes from '../../tools/permissionModes.js';

export function handlePermissionMode(message, webview) {
  var id = message.conversationId;
  if (!id || typeof id !== 'string') return;
  if (message.dismissRevision !== undefined) {
    wm.dismiss(id, message.dismissRevision);
    return;
  }
  if (message.workMode && !modes.isModeLocked(id) && wm.change(id, message.workMode, message.approveRevision)) {
    if (message.approveRevision !== undefined) et.recordEvent(id, 'onPlanApproved', { revision: message.approveRevision });
  }
  if (message.mode && message.mode !== 'readOnly' && (message.mode !== 'fullAccess' || message.confirmed === true)) {
    modes.setPermissionMode(id, message.mode);
  }
  modes.publishMode(id, webview);
}

export function handleAskPermission(webview, toolName, args, id, sessionId, parentSessionId) {
  return pc.handleAskPermission(webview, toolName, args, id, sessionId, parentSessionId);
}

export function handlePermissionResponse(message, webview) {
  return pc.respondToPermission(message, webview);
}

export function handleClearPermissionDecision(message, webview) {
  if (modes.isModeLocked(message.sessionId || message.conversationId)) return;
  return pc.clearPermissionDecisions(message, webview);
}
