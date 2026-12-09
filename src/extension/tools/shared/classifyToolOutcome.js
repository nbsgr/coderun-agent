// ==========================================
// SHARED TOOL OUTCOME CLASSIFIER
// ==========================================

var CANONICAL_OUTCOMES = {
  succeeded: 'succeeded',
  success: 'succeeded',
  completed: 'succeeded',
  failed: 'failed',
  fail: 'failed',
  error: 'failed',
  denied: 'denied',
  rejected: 'denied',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  stopped: 'stopped',
  interrupted: 'stopped',
  timeout: 'timeout',
  timed_out: 'timeout',
  timedout: 'timeout',
  unknown: 'unknown'
};

// Normalize raw status string token into canonical outcome enum or null
function normalizeOutcomeToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  var key = rawToken.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CANONICAL_OUTCOMES, key) ? CANONICAL_OUTCOMES[key] : null;
}

// Inspect legacy stored text strictly as a last-resort fallback when structured outcome flags are absent
function classifyLegacyOutcomeText(rawText) {
  var text = String(rawText || '');
  var trimmed = text.trim();
  if (!trimmed) return 'unknown';

  var lower = trimmed.toLowerCase();
  if (lower.indexOf('permission denied') !== -1 || lower.indexOf('user denied') !== -1 || lower.indexOf('rejected by user') !== -1) {
    return 'denied';
  }
  if (lower.indexOf('stopped by user') !== -1 || lower.indexOf('aborted due to user stop') !== -1 || lower.indexOf('interrupted by user') !== -1) {
    return 'stopped';
  }
  if (lower.indexOf('cancelled') === 0 || lower.indexOf('canceled') === 0 || lower.indexOf('cancelled by user') !== -1 || lower.indexOf('never executed because') !== -1) {
    return 'cancelled';
  }
  if (lower.indexOf('timed out') !== -1 || lower.indexOf('timeout after') !== -1) {
    return 'timeout';
  }
  if (/^success:\s*false\b/m.test(lower) || trimmed.indexOf('Error:') === 0) {
    return 'failed';
  }
  return 'unknown';
}

// Determine canonical tool execution outcome without guessing success on unannotated text
export function classifyToolOutcome(toolName, rawResult, payload) {
  var obj = (payload && typeof payload === 'object') ? payload : null;

  if (obj) {
    // Prefer explicit outcomeStatus stamped by toolExecutor / batch runner / MCP wrapper
    var explicitOutcome = normalizeOutcomeToken(obj.outcomeStatus);
    if (explicitOutcome) return explicitOutcome;

    // Check explicit terminal state booleans before generic success flags
    if (obj.denied === true || obj.rejected === true) return 'denied';
    if (obj.cancelled === true || obj.canceled === true) return 'cancelled';
    if (obj.stopped === true) return 'stopped';
    if (obj.timedOut === true || obj.timeout === true) return 'timeout';

    // Map MCP protocol isError flag strictly (absent on flagged MCP object = call completed)
    if (typeof obj.isError === 'boolean') {
      return obj.isError ? 'failed' : 'succeeded';
    }
    if (obj.isMcpTool === true) {
      return 'succeeded';
    }

    // Check explicit lifecycle status token when non-transient
    var statusOutcome = normalizeOutcomeToken(obj.status);
    if (statusOutcome) return statusOutcome;

    // Inspect exit codes when available (commands)
    var code = obj.exitCode !== undefined ? obj.exitCode : obj.exit_code;
    if (typeof code === 'number' && Number.isFinite(code)) {
      if (code !== 0) return 'failed';
      return obj.success === false ? 'failed' : 'succeeded';
    }

    if (typeof obj.success === 'boolean') {
      return obj.success ? 'succeeded' : 'failed';
    }

    if (obj.error) {
      return 'failed';
    }
  }

  var fallbackText = typeof rawResult === 'string'
    ? rawResult
    : ((obj && (obj.message || obj.content || obj.output || obj.error)) || '');
  return classifyLegacyOutcomeText(fallbackText);
}
