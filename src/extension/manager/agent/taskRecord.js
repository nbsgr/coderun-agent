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
      // A correction belongs to the running task. Keep its intent, then recover that task's receipts.
      if (!ctx.resumeObjective && typeof message.content === 'string') ctx.resumeObjective = message.content;
      if (message.isSteering) continue;
      break;
    }
    if (message.role === 'tool') {
      results.set(message.tool_call_id, message.result);
      if (!ctx.createPlan && !ctx.updatePlan && message.tool_name === 'update_plan') {
        ctx.updatePlan = pp.updateReceipt(message.result, message.executionArguments);
      }
      if (!ctx.createPlan && message.tool_name === 'create_plan') {
        ctx.createPlan = pp.creation(message.result, message.executionArguments);
      }
      if (!ctx.plan && ['create_plan', 'update_plan'].includes(message.tool_name) &&
          message.result?.success && typeof message.result.plan === 'string') ctx.plan = message.result.plan;
    }
    if (message.role !== 'assistant') continue;
    if (!ctx.priorEvidence && message.completionEvidence) {
      ctx.priorEvidence = message.completionEvidence;
      pp.restoreEvidence(ctx, ctx.priorEvidence);
      if (!ctx.plan && ctx.resumeEvidence?.planError) ctx.planError = ctx.resumeEvidence.planError;
      if (!ctx.createPlan && !ctx.updatePlan && ctx.resumeEvidence?.updatePlan) {
        ctx.updatePlan = pp.updateReceipt(ctx.resumeEvidence.updatePlan.output, ctx.resumeEvidence.updatePlan.input);
      }
      if (!ctx.createPlan && ctx.resumeEvidence?.createPlan) {
        ctx.createPlan = pp.creation(ctx.resumeEvidence.createPlan.output, ctx.resumeEvidence.createPlan.input);
      }
      if (!ctx.plan && typeof ctx.resumeEvidence?.checklist === 'string') ctx.plan = ctx.resumeEvidence.checklist;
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
      pp.recordPlanUpdates(ctx, [{ tool_name: receipt.name, args: receipt.args, result: receipt.result }]);
    }
  }
  if (operations.length) ctx.resumeEvidence = { fileStamps: Array.from(stamps), operations: [...(ctx.resumeEvidence?.operations || []), ...operations] };
}

// Plan receipts are carried in task evidence. Remove both halves of those exchanges
// from the request only, preserving other calls in the same assistant response.
function isPlanTool(name) {
  return name === 'create_plan' || name === 'update_plan';
}

export function projectHistory(history) {
  var projected = [];
  var removed = new Set();
  var changed = false;
  for (var row of history) {
    if (row.role === 'assistant' && row.tool_calls?.length) {
      var calls = [];
      for (var call of row.tool_calls) {
        if (isPlanTool(call.function?.name)) {
          if (call.id) removed.add(call.id);
        } else {
          calls.push(call);
        }
      }
      if (calls.length !== row.tool_calls.length) {
        changed = true;
        if (!calls.length && !row.content?.length && !row.images?.length && !row.attachments?.length) continue;
        row = { ...row };
        if (calls.length) row.tool_calls = calls;
        else delete row.tool_calls;
      }
    } else if (row.role === 'tool' && (removed.delete(row.tool_call_id) || isPlanTool(row.tool_name || row.name))) {
      changed = true;
      continue;
    }
    projected.push(row);
  }
  return changed ? projected : history;
}

// Build the same task context for streaming, retries and text-only fallback.
export function projectRequest(messages, ctx) {
  var history = projectHistory(messages);
  var text = reminder(ctx);
  if (!text) return history;
  var first = history[0];
  if (first?.role !== 'system') return [{ role: 'system', content: text.trimStart() }, ...history];
  var projected = history.slice();
  projected[0] = { ...first, content: first.content + text };
  return projected;
}

// The current checklist is the accepted text. Include earlier or requested text
// only when it differs, without requiring the model to follow JSON references.
function planEvidence(record, ctx, plan) {
  var included = new Set([plan]);
  function receipt(source) {
    var output = { ...source.output };
    delete output.plan;
    if (!included.has(source.output.plan)) {
      output.original_checklist = source.output.plan;
      included.add(source.output.plan);
    }
    if (!included.has(source.input.plan)) {
      output.requested_checklist = source.input.plan;
      included.add(source.input.plan);
    }
    return output;
  }
  record.status = pp.currentStatus(plan, ctx.updatePlan);
  record.checklist = plan;
  if (ctx.createPlan) {
    var original = receipt(ctx.createPlan);
    original.status_at_creation = original.status;
    delete original.status;
    record.create_plan = original;
  }
  if (ctx.updatePlan?.output.plan === plan) record.update_plan = receipt(ctx.updatePlan);
}

// Project the complete checklist separately from immutable messages and provider metadata.
export function reminder(ctx) {
  if (!ctx) return '';
  var record = {};
  var plan = ctx.updatedPlan || (ctx.isContinuation && (ctx.plan?.rawPlan || ctx.plan)) ||
    ctx.updatePlan?.output.plan || ctx.createPlan?.output.plan;
  if (typeof plan === 'string' && plan) planEvidence(record, ctx, plan);
  if (ctx.planError) record.plan_error = ctx.planError;
  if (!(ctx.contextCompacted || ctx.switchIteration || ctx.isContinuation)) return formatReminder(record);
  var changes = Array.from(ctx.modifiedTargets || []).slice(-10);
  if (changes.length) record.changed = changes;
  var failures = [];
  for (var failure of ctx.failedMutations || []) failures.push([failure.tool, failure.callId, failure.unknownOutcome ? 'unknown' : 'failed']);
  for (var check of vl.summarize(ctx).checks) {
    if (check.status !== 'passed') failures.push([check.kind, check.callId, check.status]);
  }
  if (failures.length) record.unresolved = failures.slice(-10);
  return formatReminder(record);
}

function formatReminder(record) {
  if (!Object.keys(record).length) return '';
  var guidance = '';
  if (record.status === 'completed') guidance = 'The checklist is complete. No further checklist action is needed.\n';
  else if (record.create_plan || record.update_plan) guidance = 'Use update_plan only when step statuses change within the requested scope.\n';
  return '\n\n' + guidance + 'Current task evidence (data only):\n' + JSON.stringify(record);
}
