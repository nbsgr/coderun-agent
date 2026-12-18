// ==========================================
// PERMISSION DECISIONS STORE
// ==========================================

var _pendingPermissions = {};
var _chatDecisions = Object.create(null);
var _callOutcomes = {};

// Return pending permission requests map
export function getPendingPermissionsMap() {
  return _pendingPermissions;
}

// Return or initialize chat-scoped decision map for a session
export function getSessionDecisionMap(sessionId) {
  var sid = sessionId || 'default';
  if (!_chatDecisions[sid]) {
    _chatDecisions[sid] = Object.create(null);
  }
  return _chatDecisions[sid];
}

// Delete stored Always Allow/Deny decisions for a session or all sessions
export function clearSessionDecisionMap(sessionId) {
  if (sessionId) {
    delete _chatDecisions[sessionId];
  } else {
    _chatDecisions = Object.create(null);
  }
}

// Check if a session currently has stored Always decisions
export function hasSessionDecisionMap(sessionId) {
  return Boolean(sessionId && _chatDecisions[sessionId]);
}

// Store resolved permission outcome keyed by toolCallId for history persistence
export function recordCallOutcome(toolCallId, outcome, sessionId) {
  if (sessionId && toolCallId) toolCallId = JSON.stringify([sessionId, toolCallId]);
  if (!toolCallId || !outcome || typeof outcome !== 'object') return;
  var keys = Object.keys(_callOutcomes);
  if (keys.length > 500) {
    for (var i = 0; i < 100; i++) {
      delete _callOutcomes[keys[i]];
    }
  }
  _callOutcomes[toolCallId] = Object.assign({}, outcome);
}

// Retrieve and clear stored permission outcome for a completed toolCallId
export function consumeCallOutcome(toolCallId, sessionId) {
  if (sessionId && toolCallId) toolCallId = JSON.stringify([sessionId, toolCallId]);
  if (!toolCallId || !_callOutcomes[toolCallId]) return null;
  var out = _callOutcomes[toolCallId];
  delete _callOutcomes[toolCallId];
  return out;
}
