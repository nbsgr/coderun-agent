// planProgressSync.js
// Advances plan checklist progress on subagent completion and final completion, and detects verification runs.
// Pure functions, traditional function declarations only.

import * as runtime from '../../agents/state/runtime.js';
import * as planningManager from '../../context/planning/planningManager.js';

// ==========================================
// PLAN CHECKLIST & VERIFICATION TRACKING
// ==========================================

function advancePlanChecklist(rawPlanStr, markAllComplete) {
  if (typeof rawPlanStr !== 'string' || !rawPlanStr.trim()) return null;
  var lines = rawPlanStr.split('\n');
  var updated = false;
  var foundIncomplete = false;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var m = line.match(/^([-*]\s*\[)([ \/xX!→>✓])(\]\s*(?:#?[0-9a-zA-Z_.-]+\s*:?|\b\d+[.)]\s*)?\s*.*)$/);
    if (m) {
      var prefix = m[1];
      var mark = m[2];
      var rest = m[3];
      var isDone = (mark === 'x' || mark === 'X' || mark === '✓');
      if (markAllComplete) {
        if (!isDone) {
          lines[i] = prefix + 'x' + rest;
          updated = true;
        }
      } else if (!isDone) {
        if (!foundIncomplete) {
          lines[i] = prefix + 'x' + rest;
          updated = true;
          foundIncomplete = true;
        } else {
          if (mark === ' ') lines[i] = prefix + '/' + rest;
          break;
        }
      }
    }
  }
  return updated ? lines.join('\n') : null;
}

function syncPlanStringWithRuntime(newPlanStr, sessionId, markAllComplete) {
  try {
    var activePlan = runtime.getCurrentPlan(sessionId);
    if (activePlan) {
      activePlan.rawPlan = newPlanStr;
      var hasIncomplete = /[-*]\s*\[[ \/]\]/.test(newPlanStr);
      if (markAllComplete || !hasIncomplete) {
        activePlan.status = 'completed';
        try {
          planningManager.updatePlanStatus(activePlan.id, 'completed');
        } catch (planErr) {
          console.debug('[AGENT LOOP] Plan status sync skipped:', planErr ? planErr.message : planErr);
        }
      }
      runtime.updatePlan(activePlan);
    }
  } catch (rtErr) {
    console.debug('[AGENT LOOP] Runtime plan sync skipped:', rtErr ? rtErr.message : rtErr);
  }
}

function extractRawPlanString(sessionCtx, sessionId) {
  var planSource = sessionCtx.plan;
  if (!planSource) {
    var rtPlan = runtime.getCurrentPlan(sessionId);
    if (rtPlan && rtPlan.rawPlan) planSource = rtPlan.rawPlan;
  }
  if (typeof planSource === 'string') return planSource;
  if (planSource && typeof planSource.rawPlan === 'string') return planSource.rawPlan;
  return '';
}

export function autoUpdatePlanOnToolSuccess(sessionCtx, sessionId, results, sendEvent) {
  if (!sessionCtx || !results || !results.length || typeof sendEvent !== 'function') return;
  var hadExplicitPlanTool = false;
  var hadRelevantSuccess = false;
  for (var i = 0; i < results.length; i++) {
    var tName = results[i].tool_name;
    if (tName === 'create_plan' || tName === 'update_plan') {
      hadExplicitPlanTool = true;
      break;
    }
    var res = results[i].result;
    if (res && res.success !== false) {
      if (tName === 'spawn_subagent' || tName === 'wait_for_subagent' || (tName === 'subagent_status' && res.progress === 'completed')) {
        hadRelevantSuccess = true;
      }
    }
  }
  if (hadExplicitPlanTool || !hadRelevantSuccess) return;
  var rawStr = extractRawPlanString(sessionCtx, sessionId);
  if (!rawStr) return;
  var updatedStr = advancePlanChecklist(rawStr, false);
  if (updatedStr) {
    if (typeof sessionCtx.plan === 'string' || !sessionCtx.plan) {
      sessionCtx.plan = updatedStr;
    } else if (typeof sessionCtx.plan === 'object') {
      sessionCtx.plan.rawPlan = updatedStr;
    }
    syncPlanStringWithRuntime(updatedStr, sessionId, false);
    sendEvent({ type: 'plan_updated', plan: updatedStr });
  }
}

export function autoCompletePlanOnDone(sessionCtx, sessionId, sendEvent) {
  if (!sessionCtx || typeof sendEvent !== 'function') return;
  var rawStr = extractRawPlanString(sessionCtx, sessionId);
  if (!rawStr) return;
  var updatedStr = advancePlanChecklist(rawStr, true);
  if (updatedStr) {
    if (typeof sessionCtx.plan === 'string' || !sessionCtx.plan) {
      sessionCtx.plan = updatedStr;
    } else if (typeof sessionCtx.plan === 'object') {
      sessionCtx.plan.rawPlan = updatedStr;
      sessionCtx.plan.status = 'completed';
    }
    syncPlanStringWithRuntime(updatedStr, sessionId, true);
    sendEvent({ type: 'plan_updated', plan: updatedStr });
  }
}

export function isVerificationToolOrCommand(toolName, args) {
  var name = String(toolName || '').toLowerCase();
  if (name === 'verify' || name === 'test' || name === 'run_tests') return true;
  if (name === 'run_command' || name === 'run_terminal_command' || name === 'run_terminal' || name === 'terminal') {
    var rawCmd = '';
    if (typeof args === 'string') {
      rawCmd = args;
    } else if (args && typeof args === 'object') {
      rawCmd = args.command || args.cmd || args.action || '';
    }
    var cmd = String(rawCmd).toLowerCase();
    return cmd.indexOf('test') !== -1 || cmd.indexOf('pytest') !== -1 || cmd.indexOf('jest') !== -1 ||
      cmd.indexOf('vitest') !== -1 || cmd.indexOf('mocha') !== -1 || cmd.indexOf('check') !== -1 ||
      cmd.indexOf('cargo test') !== -1 || cmd.indexOf('go test') !== -1;
  }
  return false;
}
