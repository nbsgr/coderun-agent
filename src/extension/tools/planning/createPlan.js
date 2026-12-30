// ==========================================
// CREATE PLAN TOOL
// ==========================================

import * as rc from './reconcileChecklist.js';
import * as rt from '../../agents/state/runtime.js';
import * as pe from '../../context/planning/planningEngine.js';
import * as gt from '../../context/session/goalTracker.js';
import * as th from '../shared/toolHelpers.js';

// Parse checklist plan string and register it in the planning engine & goal tracker
export async function* createPlanTool(args, context) {
  yield { type: 'action', action: 'create_plan', message: 'Creating execution plan' };

  var planText = (args && args.plan) || '';
  if (!planText) {
    yield { type: 'tool_result', tool: 'create_plan', success: false, message: 'Missing required parameter: plan' };
    return;
  }

  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';

  try {
    var accepted = rc.reconcile(planText, context);
    planText = accepted.text;
    var planObj = pe.buildPlanFromChecklist(planText, sessionId);
    if (!planObj) {
      var analysis = pe.analyzeRequest(planText, { workspace: workspace }, workspace);
      planObj = pe.buildPlan(analysis, sessionId);
    }
    planObj.rawPlan = planText;
    rt.registerPlan(planObj);
    rt.setCurrentPlan(planObj, sessionId);
    gt.syncWithPlan(planObj, sessionId);

    yield {
      type: 'tool_result',
      tool: 'create_plan',
      success: true,
      plan: planText,
      plan_id: planObj.id,
      status: planObj.status || 'active',
      message: 'Plan created and registered in planning engine successfully.'
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'create_plan',
      success: false,
      message: 'Plan creation failed: ' + err.message
    };
  }
}
