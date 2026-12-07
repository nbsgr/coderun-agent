// ==========================================
// PERMISSION DECISIONS STORE
// ==========================================

var _pendingPermissions = {};
var _chatDecisions = {};

// Return pending permission requests map
export function getPendingPermissionsMap() {
  return _pendingPermissions;
}

// Return or initialize chat-scoped decision map for a session
export function getSessionDecisionMap(sessionId) {
  var sid = sessionId || 'default';
  if (!_chatDecisions[sid]) {
    _chatDecisions[sid] = {};
  }
  return _chatDecisions[sid];
}

// Delete stored Always Allow/Deny decisions for a session or all sessions
export function clearSessionDecisionMap(sessionId) {
  if (sessionId) {
    delete _chatDecisions[sessionId];
  } else {
    _chatDecisions = {};
  }
}

// Check if a session currently has stored Always decisions
export function hasSessionDecisionMap(sessionId) {
  return Boolean(sessionId && _chatDecisions[sessionId]);
}
