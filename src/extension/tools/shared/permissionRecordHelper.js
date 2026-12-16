// ==========================================
// PERMISSION RECORD METADATA HELPER
// ==========================================

import * as ps from '../../repository/permissions/permissionDecisionStore.js';

// Build normalized permission record payload for persisted tool history
function createPermissionRecord(opts) {
  var args = (opts && opts.args && typeof opts.args === 'object') ? opts.args : {};
  var target = args.command || args.file_path || args.folder_path || args.url || '';
  return {
    id: opts.toolCallId || ('perm_' + Date.now()),
    tool: opts.toolName || '',
    target: target,
    decision: opts.decision || (opts.approved ? 'allow' : 'deny'),
    always: Boolean(opts.always),
    autoResolved: Boolean(opts.autoResolved),
    subagentName: opts.subagentName || null,
    subagentRole: opts.subagentRole || null,
    resolvedAt: Date.now()
  };
}

// Attach resolved permission decision metadata onto a tool execution result
export function attachPermissionRecord(toolResultObj, opts) {
  if (!toolResultObj || typeof toolResultObj !== 'object') return toolResultObj;
  var storedOutcome = opts.toolCallId ? ps.consumeCallOutcome(opts.toolCallId, opts.sessionId) : null;
  var resolvedDecision = storedOutcome && storedOutcome.decision
    ? storedOutcome.decision
    : (opts.approved ? 'allow' : 'deny');

  toolResultObj.permissionRecord = createPermissionRecord({
    toolCallId: opts.toolCallId,
    toolName: opts.toolName,
    args: opts.args,
    decision: resolvedDecision,
    always: storedOutcome ? storedOutcome.always : false,
    autoResolved: storedOutcome ? storedOutcome.autoResolved : false,
    subagentName: storedOutcome ? storedOutcome.subagentName : null,
    subagentRole: storedOutcome ? storedOutcome.subagentRole : null,
    approved: opts.approved
  });
  return toolResultObj;
}
