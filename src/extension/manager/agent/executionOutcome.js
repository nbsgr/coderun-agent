import * as vl from './verificationLedger.js';
import * as ml from './mutationLedger.js';
import * as pp from './planProgressSync.js';
import * as rq from './taskRequirements.js';

// Preserve diagnostics for the execution report without scheduling repairs.
export function evaluateReview(ctx, report) {
  if (typeof report?.passed !== 'boolean') return { status: 'unavailable', issues: [] };
  var issues = Array.from(new Set(report.issues || []));
  if (!report.passed) return { status: 'failed', issues };
  return { status: report.incomplete ? 'unavailable' : 'passed', issues };
}

export function resolve(ctx, sessionId, review, modifiedCount, planning) {
  var verification = vl.summarize(ctx);
  var activeChildren = ctx.agentIdentity?.agentType !== 'subagent' && !!ctx.executionBudget?.assignments?.size;
  var progress = planning ? { items: [], outstanding: 0 } : pp.evaluate(ctx, sessionId);
  var missing = planning ? [] : rq.missing(ctx, verification.checks);
  if (!planning) {
    for (var target of ctx.executionBudget?.invalidated || []) {
      if (ctx.modifiedTargets?.has(target)) missing.push('Observed file changed externally. Reconcile ' + target);
    }
  }
  var unresolved = ml.unresolved(ctx);
  var unknown = false;
  for (var failure of unresolved) {
    if (failure.unknownOutcome) unknown = true;
  }
  var required = !!modifiedCount || !!ctx.restoredChanges ||
    (ctx.agentIdentity?.agentType !== 'subagent' && !!ctx.executionBudget?.workspaceRevision);
  var unverified = (required || verification.executed) && !verification.passed;
  var status = 'completed';
  if (unknown || progress.revisionChanged) status = 'blocked';
  else if (unresolved.length) status = 'failed';
  else if (verification.failed || review.status === 'failed') status = 'verification_failed';
  else if (progress.outstanding || activeChildren || missing.length) status = 'partial';
  else if (unverified || review.status === 'unavailable') status = 'completed_unverified';
  var verified = status === 'completed';
  return {
    version: 1, turnEnded: true, taskStatus: status, modelCompleted: true, verified,
    createPlan: ctx.createPlan, updatePlan: ctx.updatePlan, planError: ctx.planError,
    checklist: ctx.updatedPlan || (ctx.isContinuation ? ctx.plan?.rawPlan || ctx.plan : undefined),
    approvedRevision: ctx.approvedRevision, planComplete: !planning && verified,
    modifiedFilesCount: modifiedCount, failedMutationsCount: unresolved.length, unresolved,
    reviewPassed: review.status === 'passed', reviewStatus: review.status,
    activeChildren, reviewIssues: review.issues.length, reviewFindings: review.issues, items: progress.items, missing, outstanding: progress.outstanding + missing.length,
    fileStamps: Array.from(ctx.executionBudget?.fileStamps || []).slice(-80),
    operations: (ctx.taskOperations || []).slice(-80),
    verification: { ...verification, required }, unverifiedChanges: required && !verification.passed
  };
}
