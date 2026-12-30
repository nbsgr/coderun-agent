// checklistParser.js
// Parses markdown/numbered checklist plans, migrates legacy flat plans, and formats plan prompt blocks.
// Pure functions, traditional function declarations only.

import * as ph from '../../tools/shared/planHelpers.js';
import * as ps from './planStorage.js';
import * as pb from './phaseBuilder.js';
import * as pd from './planDag.js';

// ==========================================
// CHECKLIST PARSING & CONTEXT FORMATTING
// ==========================================

export function formatPlanContext(plan) {
  if (!plan) return '';
  var complexityLabel = (plan.complexity && plan.complexity.label) || 'low';
  var lines = ['📋 **Execution Plan: ' + ps.escapePlanText(plan.goal) + '**'];
  lines.push('Plan ID: ' + (plan.id || 'unknown') + ' | Status: ' + plan.status + ' | Estimated: ~' + (plan.estimatedIterations || 0) + ' iterations | Complexity: ' + complexityLabel);

  if (plan.risks && plan.risks.length) {
    var riskDescriptions = [];
    for (var ri = 0; ri < plan.risks.length; ri++) {
      riskDescriptions.push(plan.risks[ri].description);
    }
    lines.push('Risks: ' + riskDescriptions.join('; '));
  }
  lines.push('');

  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    var phaseIcon = phase.status === 'completed' ? '✅' : phase.status === 'active' ? '▶️' : phase.status === 'failed' ? '❌' : '📌';
    lines.push(phaseIcon + ' Phase ' + (p + 1) + ': ' + ps.escapePlanText(phase.name) + ' [' + phase.status + ']');
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      var taskIcon = task.status === 'completed' ? '  ✅' : task.status === 'active' ? '  ▶️' : task.status === 'failed' ? '  ❌' : task.status === 'blocked' ? '  🔒' : '  ⬜';
      lines.push(taskIcon + ' Task ' + task.id + ': ' + ps.escapePlanText(task.description));
      if (task.dependsOn && task.dependsOn.length) lines.push('      Depends on: ' + task.dependsOn.join(', '));
      if (task.parallelWith && task.parallelWith.length) lines.push('      Parallel with: ' + task.parallelWith.join(', '));
    }
    lines.push('');
  }

  var graph = plan.executionGraph || pd.buildExecutionGraph(plan.phases || []);
  if (graph && graph.entryPoints && graph.entryPoints.length) lines.push('Entry points: ' + graph.entryPoints.join(', '));
  if (graph && graph.criticalPath && graph.criticalPath.length) lines.push('Critical path: ' + graph.criticalPath.join(' → '));
  return lines.join('\n');
}

export function formatAllActivePlans() {
  var plans = ps.loadAllActivePlans();
  if (!plans || !plans.length) return '';
  var parts = ['## 📋 ACTIVE PLANS'];
  for (var i = 0; i < plans.length; i++) {
    parts.push('');
    parts.push(formatPlanContext(plans[i]));
  }
  return parts.join('\n');
}

export function migrateLegacyPlan(legacy) {
  var tasks = [];
  for (var i = 0; i < legacy.steps.length; i++) {
    var s = legacy.steps[i];
    tasks.push({
      id: ps.generateTaskId(1, i + 1),
      phaseId: 'phase_1',
      planId: legacy.id,
      description: s.description || s.action,
      status: s.status || 'pending',
      complexity: 'medium',
      action: s.action || 'custom',
      target: s.target || '',
      toolType: s.action || 'custom',
      dependsOn: i > 0 ? [tasks[i - 1] ? tasks[i - 1].id : ''] : [],
      parallelWith: [],
      requiredContext: [],
      expectedOutput: s.expected_output || '',
      actualOutput: '',
      observations: [],
      retries: 0,
      maxRetries: 3,
      estimatedDuration: 0,
      actualDuration: 0,
      createdAt: legacy.created_at || Date.now()
    });
  }

  var phase = {
    id: 'phase_1',
    planId: legacy.id,
    name: 'Execution',
    description: 'Main execution phase',
    order: 1,
    status: legacy.status === 'completed' ? 'completed' : 'active',
    tasks: tasks,
    parallelGroups: pb.detectParallelGroups(tasks)
  };
  var complexity = { score: legacy.steps.length, label: legacy.steps.length > 5 ? 'high' : legacy.steps.length > 3 ? 'medium' : 'low' };
  return {
    id: legacy.id,
    sessionId: legacy.session_id,
    goal: legacy.goal,
    summary: pb.summarizePlan({ phases: [phase] }),
    status: legacy.status === 'completed' ? 'completed' : legacy.status === 'failed' ? 'failed' : 'in_progress',
    estimatedIterations: legacy.estimated_calls || 10,
    createdAt: legacy.created_at || Date.now(),
    updatedAt: Date.now(),
    phases: [phase],
    complexity: complexity,
    risks: legacy.risks || [],
    requiredTools: [],
    suggestions: [],
    executionGraph: null,
    observations: []
  };
}

ps.registerLegacyMigrator(migrateLegacyPlan);

export function parseChecklistPlan(planText) {
  if (typeof planText !== 'string') return [];
  var items = [];
  for (var item of ph.extractChecklistItems(planText)) {
    items.push({ id: item.explicitId || String(items.length + 1), description: item.description, status: item.status, mark: item.mark });
  }
  return items;
}

export function buildPlanFromChecklist(planText, sessionId) {
  var items = parseChecklistPlan(planText);
  if (!items.length) return null;

  var planId = ps.generatePlanId();
  var tasks = [];
  var completedCount = 0;
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (item.status === 'completed') completedCount++;
    tasks.push({
      id: item.id || ps.generateTaskId(1, i + 1),
      phaseId: 'phase_1',
      planId: planId,
      description: item.description,
      status: item.status,
      complexity: 'medium',
      action: 'custom',
      target: '',
      toolType: 'custom',
      dependsOn: i > 0 ? [tasks[i - 1].id] : [],
      parallelWith: [],
      requiredContext: [],
      expectedOutput: '',
      actualOutput: '',
      observations: [],
      retries: 0,
      maxRetries: 3,
      estimatedDuration: 0,
      actualDuration: 0,
      createdAt: Date.now()
    });
  }

  var allDone = tasks.length > 0 && completedCount === tasks.length;
  var phase = {
    id: 'phase_1',
    planId: planId,
    name: 'Execution',
    description: 'Execution Plan',
    order: 1,
    status: allDone ? 'completed' : 'active',
    tasks: tasks,
    parallelGroups: pb.detectParallelGroups(tasks)
  };
  var firstTask = tasks[0];
  var plan = {
    id: planId,
    sessionId: sessionId,
    goal: firstTask ? firstTask.description : 'Execution Plan',
    summary: '',
    status: allDone ? 'completed' : 'in_progress',
    estimatedIterations: tasks.length * 2,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    phases: [phase],
    complexity: { score: tasks.length, label: tasks.length > 5 ? 'high' : tasks.length > 3 ? 'medium' : 'low' },
    risks: [],
    requiredTools: [],
    suggestions: [],
    executionGraph: pd.buildExecutionGraph([phase]),
    observations: [],
    rawPlan: planText
  };
  plan.summary = pb.summarizePlan(plan);
  ps.persistPlan(plan);
  return plan;
}
