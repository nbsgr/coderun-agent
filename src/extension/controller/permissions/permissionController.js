// permissionController.js
// Pure controller routing permission prompt, decision, and reset requests.
// Pure functions, traditional function declarations only.

import * as pc from '../../manager/permissions/permissionCoordinator.js';

// ==========================================
// PERMISSIONS CONTROLLER
// ==========================================

export function handleAskPermission(webview, toolName, args, id, sessionId, parentSessionId) {
  return pc.handleAskPermission(webview, toolName, args, id, sessionId, parentSessionId);
}

export function handlePermissionResponse(message, webview) {
  return pc.respondToPermission(message, webview);
}

export function handleClearPermissionDecision(message, webview) {
  return pc.clearPermissionDecisions(message, webview);
}
