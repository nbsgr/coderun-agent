// Plan items advance only through explicit updates.
// Starting, waiting for, or observing a child never advances a parent's checklist.
import * as ph from '../../tools/shared/planHelpers.js';
import * as wm from './workModes.js';
import * as vl from './verificationLedger.js';

export function restoreEvidence(ctx, previous) {
  if (!previous || previous.version !== 1 || previous.approvedRevision !== ctx.approvedRevision) return;
  vl.restore(ctx, previous);
  ctx.resumeEvidence = previous;
  ctx.failedMutations = Array.isArray(previous.unresolved) ? previous.unresolved.slice() : [];
  for (var operation of ctx.failedMutations) {
    if (operation.unknownOutcome) ctx.executionBudget?.unknown.add(operation.key);
  }
  ctx.restoredItems = Array.isArray(previous.items) ? previous.items : [];
  if (ctx.restoredItems.length) {
    ctx.originalItems = [];
    for (var item of ctx.restoredItems) {
      if (typeof item?.description === 'string') ctx.originalItems.push({ description: item.description, explicitId: item.explicitId });
    }
  }
  ctx.restoredChanges = previous.modifiedFilesCount > 0;
}

function itemId(item, index) {
  return item.explicitId || vl.identity([item.description.toLowerCase().trim(), index]).slice(0, 12);
}

function checklist(text) {
  return /^\s*[-*]\s*\[[ /xX!→>✓]\]/m.test(text || '') ? ph.extractChecklistItems(text) : [];
}

// Preserve the tool's public payload, excluding host routing and UI metadata.
export function creation(result, args) {
  if (!result?.success || typeof result.plan !== 'string' || !result.plan) return;
  var input = { plan: args?.plan ?? result.args?.plan ?? result.plan };
  var output = { success: true, plan: result.plan, plan_id: result.plan_id, status: result.status, message: result.message };
  return { input, output };
}

export function updateReceipt(result, args) {
  if (!result?.success || typeof result.plan !== 'string' || !result.plan) return;
  var input = { plan: args?.plan ?? result.args?.plan ?? result.plan };
  var output = {
    success: true, plan: result.plan, status: result.status, all_tasks_completed: result.all_tasks_completed,
    completed_tasks: result.completed_tasks, total_tasks: result.total_tasks, message: result.message
  };
  return { input, output };
}

export function currentStatus(plan, update) {
  if (update?.output?.plan === plan) {
    var output = update.output;
    if (typeof output.all_tasks_completed === 'boolean') return output.all_tasks_completed ? 'completed' : 'active';
    if (output.status) return output.status;
  }
  var items = checklist(plan);
  for (var item of items) if (item.status !== 'completed') return 'active';
  return items.length ? 'completed' : 'active';
}

export function recordPlanUpdates(ctx, results) {
  if (!ctx) return;
  for (var entry of results) {
    if (!['update_plan', 'create_plan'].includes(entry.tool_name)) continue;
    if (!entry.result?.success || !entry.result.plan) {
      ctx.planError = {
        tool: entry.tool_name, success: false,
        message: entry.result?.message || entry.result?.error || entry.formattedResult || 'Checklist unchanged.'
      };
      continue;
    }
    delete ctx.planError;
    ctx.updatedPlan = entry.result.plan;
    if (entry.tool_name === 'create_plan') {
      ctx.createPlan = creation(entry.result, entry.args);
      ctx.updatePlan = undefined;
      ctx.restoredItems = [];
    } else {
      ctx.updatePlan = updateReceipt(entry.result, entry.args);
    }
    // Each accepted update contains the whole list, including newly added items.
    ctx.originalItems = checklist(ctx.updatedPlan);
  }
}

function matchItem(item, candidates, used) {
  for (var candidate of candidates) {
    if (used.has(candidate)) continue;
    if (item.explicitId) {
      if (candidate.explicitId !== item.explicitId) continue;
    } else if (candidate.description.trim().toLowerCase() !== item.description.trim().toLowerCase()) continue;
    used.add(candidate);
    return candidate;
  }
}

export function evaluate(ctx, id) {
  var pending = wm.pendingPlan(id);
  var revisionChanged = ctx.approvedRevision !== pending?.revision;
  var current = ctx.updatedPlan || (ctx.isContinuation && (ctx.plan?.rawPlan || ctx.plan)) || '';
  var actual = typeof current === 'string' ? checklist(current) : [];
  if (!actual.length && ctx.restoredItems) actual = ctx.restoredItems;
  var original = checklist(pending?.text);
  if (!original.length && pending?.text) original = ph.extractChecklistItems(pending.text);
  if (!original.length) original = ctx.originalItems || [];
  if (!original.length && ctx.currentUserPrompt && !ctx.isContinuation) original = checklist(ctx.currentUserPrompt);
  var items = [];
  var used = new Set();
  var sequence = original.slice();
  for (var item of original) matchItem(item, actual, used);
  for (var extra of actual) {
    if (!used.has(extra)) sequence.push(extra);
  }
  used.clear();
  var outstanding = 0;
  for (var spec of sequence) {
    var match = matchItem(spec, actual, used);
    var key = itemId(spec, items.length);
    var status = match?.status || 'pending';
    if (status !== 'completed') outstanding++;
    items.push({ id: key, explicitId: spec.explicitId, description: (match || spec).description.slice(0, 300), status });
  }
  return { items, outstanding, revisionChanged };
}
