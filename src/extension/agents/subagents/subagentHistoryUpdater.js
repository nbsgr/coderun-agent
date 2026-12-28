// ==========================================
// SUBAGENT LAUNCH MESSAGE STATUS UPDATER
// ==========================================

var ACTIVE_LAUNCH_STATUS_MAP = {
  pending: true,
  running: true,
  waiting: true,
  paused: true,
  pausing: true,
  starting: true,
  active: true
};

// Extract target subagent identifier from a persisted launch or response tool message
function extractSubagentIdFromMessage(msg) {
  if (!msg || typeof msg !== 'object') return '';
  var res = msg.result && typeof msg.result === 'object' ? msg.result : null;
  var args = msg.args && typeof msg.args === 'object' ? msg.args : null;
  return (res && (res.subagent_id || res.agentId || res.id)) ||
    (args && (args.subagent_id || args.agentId || args.id)) ||
    '';
}

// Reconcile earlier spawn_subagent or resume_subagent messages once subagent finishes or stops
export function markSubagentLaunchMessageSettled(messages, subagentId, outcome) {
  if (!Array.isArray(messages) || !subagentId) return false;
  var normId = String(subagentId).trim();
  if (!normId) return false;

  var rawStatus = String((outcome && outcome.status) || 'completed').toLowerCase();
  var finalStatus = rawStatus;
  if (!['stopped', 'cancelled', 'interrupted', 'max_iterations'].includes(rawStatus)) {
    finalStatus = rawStatus === 'failed' || rawStatus === 'error' || outcome?.success === false ? 'failed' : 'completed';
  }
  var changed = false;

  for (var i = messages.length - 1; i >= 0; i--) {
    var msg = messages[i];
    if (!msg || msg.role !== 'tool') continue;
    if (msg.tool_name !== 'spawn_subagent' && msg.tool_name !== 'resume_subagent') continue;

    var msgSubId = extractSubagentIdFromMessage(msg);
    if (!msgSubId) continue;
    if (String(msgSubId).trim() !== normId) continue;

    var res = msg.result && typeof msg.result === 'object' ? msg.result : {};
    if (res.success === false && !res.status) continue;
    if (res.subagentSessionId && outcome?.subagentSessionId && res.subagentSessionId !== outcome.subagentSessionId) continue;
    var currentStatus = String(res.status || '').toLowerCase();
    if (!ACTIVE_LAUNCH_STATUS_MAP[currentStatus] && res.status) continue;

    var updatedResult = Object.assign({}, res, {
      status: finalStatus,
      success: finalStatus === 'completed'
    });
    if (outcome && outcome.output && !updatedResult.output) {
      updatedResult.summary = outcome.output;
    }
    messages[i] = Object.assign({}, msg, { result: updatedResult });
    changed = true;
  }

  return changed;
}
