// planLifecycleService.js
// Builds, retrieves, updates, observes, and replans hierarchical execution plans.
// Pure functions, traditional function declarations only.

import * as runtime from '../../agents/state/runtime.js';
import * as ps from './planStorage.js';
import * as ia from './intentAnalyzer.js';
import * as pb from './phaseBuilder.js';
import * as pd from './planDag.js';

// ==========================================
// PLAN LIFECYCLE & RE-PLANNING OPERATIONS
// ==========================================

export function buildPlan(analysis, sessionId) {
  var planId = ps.generatePlanId();
  var phases = pb.buildPhases(analysis);
  var plan = {
    id: planId,
    sessionId: sessionId,
    goal: analysis.goal,
    summary: '',
    status: 'active',
    estimatedIterations: analysis.estimatedIterations,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    phases: phases,
    complexity: analysis.complexity,
    risks: analysis.risks,
    requiredTools: analysis.requiredTools,
    suggestions: analysis.suggestions,
    executionGraph: null,
    observations: []
  };

  pb.reindexTasks(plan);
  plan.executionGraph = pd.buildExecutionGraph(plan.phases);
  if (plan.phases && plan.phases.length && plan.phases[0].tasks && plan.phases[0].tasks.length) {
    plan.phases[0].status = 'active';
    plan.phases[0].tasks[0].status = 'active';
    plan.phases[0].tasks[0].startedAt = Date.now();
  }
  plan.summary = pb.summarizePlan(plan);
  ps.persistPlan(plan);
  return plan;
}

export function getPlan(planId) {
  return ps.loadPlan(planId);
}

export function updatePlanStatus(planId, status) {
  if (!ps.VALID_PLAN_STATUSES.has(status)) {
    console.warn('[PLAN ENGINE] Invalid plan status:', status);
    return false;
  }
  var plan = ps.loadPlan(planId);
  if (!plan) return false;
  plan.status = status;
  plan.updatedAt = Date.now();
  ps.persistPlan(plan);
  return true;
}

export function updateTaskStatus(planId, taskId, status, observation, sessionId) {
  if (status === 'in_progress') status = 'active';
  if (!ps.VALID_TASK_STATUSES.has(status)) {
    console.warn('[PLAN ENGINE] Invalid task status:', status);
    return { success: false, blockedTasks: [], readyTasks: [] };
  }

  var plan = ps.loadPlan(planId);
  if (!plan) {
    try {
      var currentRuntimePlan = runtime.getCurrentPlan(sessionId);
      if (currentRuntimePlan && (currentRuntimePlan.id === planId || !planId)) {
        plan = currentRuntimePlan;
      }
    } catch (rtErr) {
      console.debug('[PLAN ENGINE] Runtime plan lookup skipped:', rtErr ? rtErr.message : rtErr);
    }
  }
  if (!plan) return { success: false, blockedTasks: [], readyTasks: [] };

  var task = pb.findTaskInPlan(plan, taskId);
  if (!task) return { success: false, blockedTasks: [], readyTasks: [] };

  if (observation) {
    if (!plan.observations) plan.observations = [];
    plan.observations.push({
      taskId: taskId,
      type: observation.type || 'info',
      detail: observation.detail || '',
      timestamp: Date.now(),
      source: observation.source || 'system'
    });
    if (!task.observations) task.observations = [];
    task.observations.push({
      type: observation.type || 'info',
      detail: observation.detail || '',
      timestamp: Date.now(),
      source: observation.source || 'system'
    });
  }

  task.status = status;
  task.actualOutput = observation && observation.output ? observation.output : task.actualOutput;
  if (status === 'active') task.startedAt = Date.now();
  if (status === 'completed' || status === 'failed') task.completedAt = Date.now();

  plan.updatedAt = Date.now();
  pb.updatePhaseStatus(plan, task.phaseId);
  plan.executionGraph = pd.buildExecutionGraph(plan.phases);
  ps.persistPlan(plan);

  return {
    success: true,
    plan: plan,
    blockedTasks: pd.getBlockedTasksFromPlan(plan),
    readyTasks: pd.getReadyTasksFromPlan(plan)
  };
}

export function addObservation(planId, observation) {
  var plan = ps.loadPlan(planId);
  if (!plan) return false;
  if (!plan.observations) plan.observations = [];
  plan.observations.push({
    taskId: null,
    type: observation.type || 'info',
    detail: observation.detail || '',
    timestamp: Date.now(),
    source: observation.source || 'system'
  });
  plan.updatedAt = Date.now();
  ps.persistPlan(plan);
  return true;
}

function mergePhases(oldPlan, newPhases) {
  var merged = [];
  for (var p = 0; p < newPhases.length; p++) {
    var newPhase = newPhases[p];
    var oldPhase = pb.findPhaseByOrder(oldPlan, newPhase.order);
    if (oldPhase && oldPhase.status === 'completed') {
      merged.push(oldPhase);
    } else {
      newPhase.planId = oldPlan.id;
      for (var t = 0; t < newPhase.tasks.length; t++) {
        newPhase.tasks[t].planId = oldPlan.id;
      }
      merged.push(newPhase);
    }
  }
  return merged;
}

function revisePlan(plan) {
  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      if (task.status === 'blocked' && task.dependsOn && task.dependsOn.length) {
        var anyDepFailed = false;
        for (var d = 0; d < task.dependsOn.length; d++) {
          var depTask = pb.findTaskInPlan(plan, task.dependsOn[d]);
          if (depTask && depTask.status === 'failed') {
            anyDepFailed = true;
            break;
          }
        }
        if (anyDepFailed) task.status = 'skipped';
      }
    }
  }
  return plan;
}

export function replanFromObservation(planId, observation, workspace) {
  var plan = ps.loadPlan(planId);
  if (!plan) return null;

  if (!plan.observations) plan.observations = [];
  plan.observations.push({
    taskId: null,
    type: observation.type || 'info',
    detail: observation.detail || '',
    timestamp: Date.now(),
    source: observation.source || 'system',
    revision: plan.phases.length
  });

  if (observation.revisedGoal) {
    var ws = workspace || plan.workspace || '';
    var analysis = ia.analyzeRequest(observation.revisedGoal, null, ws);
    var newPhases = pb.buildPhases(analysis);
    plan.phases = mergePhases(plan, newPhases);
    plan.goal = observation.revisedGoal;
    plan.estimatedIterations = analysis.estimatedIterations;
    plan.complexity = analysis.complexity;
    plan.risks = analysis.risks;
    plan.requiredTools = analysis.requiredTools;
  } else {
    plan = revisePlan(plan);
  }

  pb.reindexTasks(plan);
  plan.executionGraph = pd.buildExecutionGraph(plan.phases);
  plan.summary = pb.summarizePlan(plan);
  plan.updatedAt = Date.now();
  ps.persistPlan(plan);
  return plan;
}
