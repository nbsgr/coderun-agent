// checklistParser.js
// Parses markdown/numbered checklist plans, migrates legacy flat plans, and formats plan prompt blocks.
// Pure functions, traditional function declarations only.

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
  var rawLines = planText.split('\n');
  var autoId = 0;
  var currentItem = null;

  for (var i = 0; i < rawLines.length; i++) {
    var rawLine = rawLines[i];
    var trimmed = rawLine.trim();
    if (!trimmed) continue;

    var match = trimmed.match(/^[-*]\s*\[([ \/xX!→>✓])\]\s*(?:#?([0-9a-zA-Z_.-]+)\s*:?|\b(\d+)[.)]\s*)?\s*(.*)$/);
    if (match) {
      if (currentItem) items.push(currentItem);
      autoId++;
      var mark = match[1];
      var rawId = match[2] || match[3] || String(autoId);
      var id = String(rawId).replace(/[.:)]+$/, '');
      var desc = match[4] || trimmed;
      var status = (mark === 'x' || mark === 'X' || mark === '✓') ? 'completed' : (mark === '!' ? 'failed' : ((mark === '→' || mark === '>' || mark === '/') ? 'active' : 'pending'));
      currentItem = { id: id, description: desc, status: status, mark: mark };
    } else if (currentItem && (rawLine.startsWith('  ') || rawLine.startsWith('\t'))) {
      currentItem.description += ' ' + trimmed;
    }
  }
  if (currentItem) items.push(currentItem);

  if (items.length === 0) {
    var numAutoId = 0;
    var numCurrent = null;
    for (var j = 0; j < rawLines.length; j++) {
      var nLine = rawLines[j];
      var nTrimmed = nLine.trim();
      if (!nTrimmed) continue;
      var numMatch = nTrimmed.match(/^(?:#?(\d+)[.):]\s+|\b(\d+)[.)]\s+)(.*)$/);
      if (numMatch) {
        if (numCurrent) items.push(numCurrent);
        numAutoId++;
        var numRawId = numMatch[1] || numMatch[2] || String(numAutoId);
        numCurrent = { id: String(numRawId).replace(/[.:)]+$/, ''), description: numMatch[3] || nTrimmed, status: 'pending', mark: ' ' };
      } else if (numCurrent && (nLine.startsWith('  ') || nLine.startsWith('\t'))) {
        numCurrent.description += ' ' + nTrimmed;
      }
    }
    if (numCurrent) items.push(numCurrent);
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
    status: allDone ? 'completed' : 'active',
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
