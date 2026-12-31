// ==========================================
// UPDATE PLAN TOOL
// ==========================================

import * as rc from './reconcileChecklist.js';
import * as rt from '../../agents/state/runtime.js';
import * as pm from '../../context/planning/planningManager.js';
import * as pe from '../../context/planning/planningEngine.js';
import * as gt from '../../context/session/goalTracker.js';
import * as th from '../shared/toolHelpers.js';
import * as ph from '../shared/planHelpers.js';

// Update task completion boxes in the active checklist plan and sync goal state
export async function* updatePlanTool(args, context) {
  yield { type: 'action', action: 'update_plan', message: 'Updating execution plan' };

  var planText = (args && args.plan) || '';
  if (!planText) {
    yield { type: 'tool_result', tool: 'update_plan', success: false, message: 'Missing required parameter: plan' };
    return;
  }

  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';

  try {
    var activePlan = rt.getCurrentPlan(sessionId);
    var existingTasks = ph.getExistingPlanTasks(activePlan);
    var accepted = rc.reconcile(planText, context);
    planText = accepted.text;
    var parsedItems = accepted.items;
    if (accepted.omitted) throw new Error('The update omitted existing checklist items. Include the complete checklist.');
    var usedTaskIds = {};
    var totalTasks = parsedItems.length;
    var completedTasks = 0;

    for (var itemIdx = 0; itemIdx < parsedItems.length; itemIdx++) {
      var item = parsedItems[itemIdx];
      var resolvedId = ph.resolveMatchingTaskId(item.explicitId, item.description, existingTasks, usedTaskIds, itemIdx + 1);

      if (item.status === 'completed') {
        completedTasks++;
      }

      if (activePlan) {
        pm.updateTaskStatus(activePlan.id, resolvedId, item.status, item.description, sessionId);
        gt.updateGoalStatus(resolvedId, item.status, sessionId, item.description);
      }
    }

    var allDone = totalTasks > 0 && completedTasks === totalTasks && !accepted.outstanding;

    if (activePlan) {
      activePlan.rawPlan = planText;
      activePlan.status = allDone ? 'completed' : 'in_progress';
      pm.updatePlanStatus(activePlan.id, activePlan.status);
      rt.updatePlan(activePlan);
    } else {
      var planObj = pe.buildPlanFromChecklist(planText, sessionId);
      if (!planObj) {
        var analysis = pe.analyzeRequest(planText, { workspace: workspace }, workspace);
        planObj = pe.buildPlan(analysis, sessionId);
      }
      planObj.rawPlan = planText;
      if (allDone) {
        planObj.status = 'completed';
      }
      rt.registerPlan(planObj);
      rt.setCurrentPlan(planObj, sessionId);
      gt.syncWithPlan(planObj, sessionId);
    }

    yield {
      type: 'tool_result',
      tool: 'update_plan',
      success: true,
      plan: planText,
      status: allDone ? 'completed' : 'active',
      all_tasks_completed: allDone,
      completed_tasks: completedTasks,
      total_tasks: totalTasks,
      message: allDone
        ? 'Plan updated successfully. All ' + completedTasks + '/' + totalTasks + ' tasks are completed — plan is marked as finished.'
        : 'Plan updated: ' + completedTasks + '/' + totalTasks + ' tasks completed.'
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'update_plan',
      success: false,
      message: 'Plan update failed: ' + err.message
    };
  }
}
