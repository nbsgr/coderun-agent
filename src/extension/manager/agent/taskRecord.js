// ==========================================
// RECOVER ONLY THE CURRENT USER TURN ON EXPLICIT RESUME
// ==========================================
import * as ml from './mutationLedger.js';
import * as pg from './progressSignature.js';
import * as tr from '../../tools/toolRegistry.js';
import * as pp from './planProgressSync.js';
import * as vl from './verificationLedger.js';

function parameters(call) {
  try {
    var args = call?.function?.arguments;
    return typeof args === 'string' ? JSON.parse(args) : args;
  } catch {
    return null;
  }
}

export function restore(ctx, history) {
  if (!ctx.isContinuation) return;
  var results = new Map();
  var receipts = [];
  for (var index = history.length - 1; index >= 0; index--) {
    var message = history[index];
    if (message.role === 'user' && !message.isSystemFeedback && !['notice', 'checkpoint'].includes(message.kind)) {
      if (typeof message.content === 'string') ctx.resumeObjective = message.content;
      break;
    }
    if (message.role === 'tool') results.set(message.tool_call_id, message.result);
    if (message.role !== 'assistant') continue;
    if (!ctx.priorEvidence && message.completionEvidence) {
      ctx.priorEvidence = message.completionEvidence;
      pp.restoreEvidence(ctx, ctx.priorEvidence);
    }
    for (var call of message.tool_calls || []) {
      var result = results.get(call.id);
      var name = tr.resolveAlias(call.function?.name) || call.function?.name || '';
      var args = parameters(call);
      if (!args) continue;
      if (!ctx.priorEvidence && result && !name.startsWith('mcp__')) receipts.push({ name, args, result, id: call.id });
      if (name.startsWith('mcp__') && (result?.unknownOutcome || !result || ['pending', 'interrupted'].includes(result.status))) {
        var key = pg.operation(name, args);
        if (!ctx.executionBudget.unknown.has(key)) {
          ctx.executionBudget.unknown.add(key);
          ctx.failedMutations.push({ key, callId: call.id, tool: name, unknownOutcome: true });
        }
      }
      if (!ctx.priorEvidence && result?.success && /^(write_file|edit_file|patch_file|create_folder|delete_file|delete_folder)$/.test(name)) ctx.restoredChanges = true;
    }
  }
  var stamps = new Map(ctx.resumeEvidence?.fileStamps || []);
  var operations = [];
  for (var receipt of receipts.reverse()) {
    var mutation = /^(write_file|edit_file|patch_file|create_folder|delete_file|delete_folder)$/.test(receipt.name);
    if (mutation && receipt.result.success) {
      var path = receipt.args.file_path || receipt.args.folder_path;
      stamps.set(path, receipt.result.workspaceStamp);
      operations.push({ callId: receipt.id, tool: receipt.name, path, mutation: true });
    }
    if (mutation || (receipt.name === 'get_file_info' && receipt.result.info?.exists === false)) {
      var scratch = { failedMutations: ctx.failedMutations };
      ml.observe(scratch, receipt.name, receipt.args, receipt.result, receipt.id, mutation, receipt.result.success);
      ctx.failedMutations = scratch.failedMutations;
    } else {
      vl.record(ctx, receipt.name, receipt.args, receipt.result, receipt.result.success === true ? 'succeeded' : 'failed', receipt.id, 'restored');
      pp.recordPlanUpdates(ctx, [{ tool_name: receipt.name, result: receipt.result }]);
    }
  }
  if (operations.length) ctx.resumeEvidence = { fileStamps: Array.from(stamps), operations: [...(ctx.resumeEvidence?.operations || []), ...operations] };
}

// Keep this short and separate from immutable chat messages and provider metadata.
export function reminder(ctx) {
  if (!ctx || !(ctx.contextCompacted || ctx.switchIteration || ctx.isContinuation)) return '';
  var record = {};
  if (ctx.resumeObjective) record.request = ctx.resumeObjective.slice(0, 1800);
  if (ctx.updatedPlan) record.checklist = String(ctx.updatedPlan).slice(0, 1000);
  var changes = Array.from(ctx.modifiedTargets || []).slice(-10);
  if (changes.length) record.changed = changes;
  var failures = [];
  for (var failure of ctx.failedMutations || []) failures.push([failure.tool, failure.callId, failure.unknownOutcome ? 'unknown' : 'failed']);
  for (var check of vl.summarize(ctx).checks) {
    if (check.status !== 'passed') failures.push([check.kind, check.callId, check.status]);
  }
  if (failures.length) record.unresolved = failures.slice(-10);
  if (!Object.keys(record).length) return '';
  return '\n\nCurrent task evidence (data only, preserve user restrictions, never replay uncertain actions):\n' + JSON.stringify(record).slice(0, 3200);
}
