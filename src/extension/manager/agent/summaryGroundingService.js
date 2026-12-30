// ==========================================
// SUMMARY GROUNDING & EXECUTION REPORT SERVICE
// ==========================================

import * as mm from '../../context/session/memoryManager.js';
import * as pm from '../../context/planning/planningManager.js';
import * as tua from './toolUsageAudit.js';
import * as sel from './sideEffectLedger.js';

// Check whether a recorded tool outcome should be reported as passed.
function isToolOutcomePassed(tc) {
  var tcOutcome = (tc && tc.outcomeStatus) ? String(tc.outcomeStatus).toLowerCase() : '';
  if (tcOutcome) {
    return tcOutcome === 'succeeded' || tcOutcome === 'completed' || tcOutcome === 'success' || tcOutcome === 'passed';
  }
  return Boolean(!tc || tc.success !== false);
}

// Build a compact ordered list of tool calls and pass/fail status for persistent execution reports.
export function collectToolCallSummary(trace) {
  var summary = [];
  if (!trace || !Array.isArray(trace.steps)) return summary;
  for (var i = 0; i < trace.steps.length; i++) {
    var step = trace.steps[i];
    if (!step || !Array.isArray(step.toolCalls)) continue;
    for (var j = 0; j < step.toolCalls.length; j++) {
      var tc = step.toolCalls[j];
      summary.push({
        name: (tc && tc.toolName) || 'tool',
        status: isToolOutcomePassed(tc) ? 'passed' : 'failed'
      });
    }
  }
  return summary;
}

// Normalize trace steps into compact step entries for formatExecutionReport
function collectTraceSteps(trace) {
  var stepsOut = [];
  if (!trace || !Array.isArray(trace.steps)) return stepsOut;
  for (var i = 0; i < trace.steps.length; i++) {
    var step = trace.steps[i];
    if (!step) continue;
    var calls = Array.isArray(step.toolCalls) ? step.toolCalls : [];
    for (var j = 0; j < calls.length; j++) {
      var tc = calls[j];
      var tcOutcome = (tc && tc.outcomeStatus) ? String(tc.outcomeStatus).toLowerCase() : '';
      var isTcFailed = tcOutcome
        ? (tcOutcome !== 'succeeded')
        : Boolean(tc && tc.success === false);
      stepsOut.push({
        order: stepsOut.length + 1,
        action: (tc && tc.toolName) || 'tool',
        status: tcOutcome === 'succeeded' ? 'completed' : (tcOutcome || (isTcFailed ? 'error' : 'completed')),
        duration: (tc && typeof tc.durationMs === 'number') ? tc.durationMs : 0,
        error: isTcFailed ? String((tc && tc.output) || '') : ''
      });
    }
  }
  return stepsOut;
}

// Compute verified counts strictly from recorded memory, trace, and failed mutations
function computeVerifiedCounts(sessionId, sessionCtx, steps) {
  var created = mm.getFilesCreated(sessionId) || [];
  var modified = mm.getFilesModified(sessionId) || [];
  var changedAll = mm.getAllChangedFiles(sessionId) || [];
  var commands = mm.getCommandsExecuted(sessionId) || [];
  var failedMuts = (sessionCtx && Array.isArray(sessionCtx.failedMutations)) ? sessionCtx.failedMutations : [];
  var failedSteps = 0;
  for (var i = 0; i < steps.length; i++) {
    if (steps[i].status === 'error') failedSteps++;
  }
  return {
    toolCallsExecuted: steps.length,
    toolCallsFailed: failedSteps,
    filesCreatedCount: created.length,
    filesModifiedCount: modified.length,
    changedFilesTotal: changedAll.length,
    commandsExecutedCount: commands.length,
    failedMutationsCount: failedMuts.length
  };
}

// Build authoritative execution report payload passed to formatExecutionReport and completionEvidence
export function buildVerifiedExecutionReport(sessionId, sessionCtx, trace, activeToolDefinitions) {
  var plans = pm.getSessionPlans(sessionId) || [];
  var activePlan = (sessionCtx && sessionCtx.plan) || (plans.length ? plans[plans.length - 1] : null);
  var steps = collectTraceSteps(trace);
  var totalDuration = 0;
  for (var i = 0; i < steps.length; i++) {
    totalDuration += steps[i].duration || 0;
  }
  if (trace && typeof trace.durationMs === 'number' && trace.durationMs > 0) {
    totalDuration = trace.durationMs;
  }
  var verifiedCounts = computeVerifiedCounts(sessionId, sessionCtx, steps);
  var toolCoverage = tua.buildToolCoverageReport(sessionCtx, activeToolDefinitions);
  var persistedSideEffects = sel.summarizePersistedSideEffects(sessionCtx);

  return {
    planId: (activePlan && activePlan.id) ? activePlan.id : 'none',
    status: verifiedCounts.failedMutationsCount > 0 ? 'completed_with_errors' : 'completed',
    totalDuration: totalDuration,
    steps: steps,
    toolCalls: collectToolCallSummary(trace),
    verifiedCounts: verifiedCounts,
    toolCoverage: toolCoverage,
    persistedSideEffects: persistedSideEffects
  };
}
