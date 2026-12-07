// phaseBuilder.js
// Builds intent-driven execution phases, re-indexes task graphs, and locates tasks/phases inside plans.
// Pure functions, traditional function declarations only.

import * as ps from './planStorage.js';

// ==========================================
// PHASE CONSTRUCTION & TASK INDEXING
// ==========================================

export function detectParallelGroups(tasks) {
  var groups = [];
  var assigned = {};

  for (var i = 0; i < tasks.length; i++) {
    if (assigned[tasks[i].id]) continue;
    var group = [tasks[i]];
    assigned[tasks[i].id] = true;

    for (var j = i + 1; j < tasks.length; j++) {
      if (assigned[tasks[j].id]) continue;
      var noDep = true;
      for (var k = 0; k < group.length; k++) {
        if (tasks[j].dependsOn.indexOf(group[k].id) !== -1 ||
            group[k].dependsOn.indexOf(tasks[j].id) !== -1) {
          noDep = false;
          break;
        }
      }
      if (noDep) {
        group.push(tasks[j]);
        assigned[tasks[j].id] = true;

        var parallelIds = [];
        for (var g = 0; g < group.length; g++) {
          if (group[g].id !== tasks[j].id) {
            parallelIds.push(group[g].id);
          }
        }
        tasks[j].parallelWith = parallelIds;

        for (var g2 = 0; g2 < group.length; g2++) {
          if (group[g2].id !== tasks[j].id) {
            if (!group[g2].parallelWith) group[g2].parallelWith = [];
            if (group[g2].parallelWith.indexOf(tasks[j].id) === -1) {
              group[g2].parallelWith.push(tasks[j].id);
            }
          }
        }
      }
    }
    groups.push(group);
  }
  return groups;
}

export function buildPhase(order, name, description, taskDefs) {
  var tasks = [];
  for (var i = 0; i < taskDefs.length; i++) {
    var def = taskDefs[i];
    tasks.push({
      id: ps.generateTaskId(order, i + 1),
      phaseId: 'phase_' + order,
      planId: null,
      description: def.desc,
      status: 'pending',
      complexity: def.complexity || 'low',
      action: def.action,
      target: def.target || '',
      toolType: def.action,
      dependsOn: def.dependsOn || [],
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

  return {
    id: 'phase_' + order,
    planId: null,
    name: name,
    description: description,
    order: order,
    status: 'pending',
    tasks: tasks,
    parallelGroups: detectParallelGroups(tasks)
  };
}

export function buildPhases(analysis) {
  var phases = [];
  var intent = analysis.intent;
  switch (intent.type) {
    case 'code_generation':
      phases.push(buildPhase(1, 'Research & Context', 'Gather existing code context and patterns', [
        { desc: 'Search for relevant existing files', action: 'search', target: 'project', complexity: 'low' },
        { desc: 'Read related files to understand patterns', action: 'read', target: 'files', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Implementation', 'Write the new code', [
        { desc: 'Create or modify the target file', action: 'write', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2'] }
      ]));
      phases.push(buildPhase(3, 'Verification', 'Verify correctness', [
        { desc: 'Verify file was created correctly', action: 'verify', target: 'file', complexity: 'low', dependsOn: ['t2_1'] },
        { desc: 'Run build or syntax check if applicable', action: 'verify', target: 'build', complexity: 'low', dependsOn: ['t3_1'] }
      ]));
      break;
    case 'refactoring':
      phases.push(buildPhase(1, 'Analysis', 'Understand current implementation', [
        { desc: 'Locate code to refactor', action: 'search', target: 'files', complexity: 'low' },
        { desc: 'Read the existing implementation', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Refactoring', 'Apply refactoring changes', [
        { desc: 'Apply refactoring changes', action: 'edit', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2'] }
      ]));
      phases.push(buildPhase(3, 'Verification', 'Verify no regressions', [
        { desc: 'Run tests to verify', action: 'verify', target: 'tests', complexity: 'low', dependsOn: ['t2_1'] }
      ]));
      break;
    case 'debugging':
      phases.push(buildPhase(1, 'Diagnosis', 'Reproduce and diagnose the issue', [
        { desc: 'Find the problematic code', action: 'search', target: 'files', complexity: 'low' },
        { desc: 'Read relevant source files', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] },
        { desc: 'Run diagnostic commands', action: 'terminal', target: 'diagnostic', complexity: 'medium', dependsOn: ['t1_2'] }
      ]));
      phases.push(buildPhase(2, 'Fix', 'Apply the fix', [
        { desc: 'Edit the file to fix the bug', action: 'edit', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2', 't1_3'] }
      ]));
      phases.push(buildPhase(3, 'Verify', 'Confirm the fix', [
        { desc: 'Verify the fix works', action: 'verify', target: 'fix', complexity: 'low', dependsOn: ['t2_1'] }
      ]));
      break;
    case 'testing':
      phases.push(buildPhase(1, 'Test Discovery', 'Find existing tests and patterns', [
        { desc: 'Locate test files', action: 'search', target: 'tests', complexity: 'low' },
        { desc: 'Read existing tests for patterns', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Test Writing', 'Write or update tests', [
        { desc: 'Write or update test file', action: 'write', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2'] }
      ]));
      phases.push(buildPhase(3, 'Test Execution', 'Run tests to verify', [
        { desc: 'Run the test suite', action: 'terminal', target: 'tests', complexity: 'low', dependsOn: ['t2_1'] }
      ]));
      break;
    case 'exploration':
      phases.push(buildPhase(1, 'Discovery', 'Search and read relevant files', [
        { desc: 'Search for relevant files', action: 'search', target: 'files', complexity: 'low' },
        { desc: 'Read discovered files', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Synthesis', 'Synthesize findings', [
        { desc: 'Summarize findings and provide answer', action: 'summarize', target: 'findings', complexity: 'low', dependsOn: ['t1_1', 't1_2'] }
      ]));
      break;
    case 'build':
    case 'execution':
      phases.push(buildPhase(1, 'Execution', 'Run the command', [
        { desc: 'Execute the command', action: 'terminal', target: 'command', complexity: 'medium' }
      ]));
      phases.push(buildPhase(2, 'Verification', 'Verify the output', [
        { desc: 'Check command output for errors', action: 'verify', target: 'output', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      break;
    case 'architecture':
      phases.push(buildPhase(1, 'Codebase Analysis', 'Analyze project structure and dependencies', [
        { desc: 'List project structure', action: 'search', target: 'project', complexity: 'low' },
        { desc: 'Search for key patterns and modules', action: 'search', target: 'patterns', complexity: 'low', dependsOn: ['t1_1'] },
        { desc: 'Read architecture-relevant files', action: 'read', target: 'files', complexity: 'medium', dependsOn: ['t1_2'] }
      ]));
      phases.push(buildPhase(2, 'Synthesis', 'Document architecture analysis', [
        { desc: 'Provide architecture analysis', action: 'summarize', target: 'architecture', complexity: 'medium', dependsOn: ['t1_1', 't1_2', 't1_3'] }
      ]));
      break;
    case 'configuration':
      phases.push(buildPhase(1, 'Discovery', 'Find configuration files', [
        { desc: 'Search for configuration files', action: 'search', target: 'config', complexity: 'low' },
        { desc: 'Read current configuration', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Modification', 'Apply configuration changes', [
        { desc: 'Edit configuration file', action: 'edit', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2'] },
        { desc: 'Run command to apply changes if needed', action: 'terminal', target: 'command', complexity: 'low', dependsOn: ['t2_1'] }
      ]));
      break;
    case 'documentation':
      phases.push(buildPhase(1, 'Research', 'Gather information', [
        { desc: 'Search for relevant files to document', action: 'search', target: 'files', complexity: 'low' },
        { desc: 'Read code to understand what to document', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] }
      ]));
      phases.push(buildPhase(2, 'Writing', 'Write documentation', [
        { desc: 'Write or update documentation', action: 'write', target: 'file', complexity: 'medium', dependsOn: ['t1_1', 't1_2'] }
      ]));
      break;
    default:
      phases.push(buildPhase(1, 'Investigation', 'Explore and understand', [
        { desc: 'Search for relevant context', action: 'search', target: 'context', complexity: 'low' },
        { desc: 'Read relevant files', action: 'read', target: 'file', complexity: 'low', dependsOn: ['t1_1'] },
        { desc: 'Provide response', action: 'summarize', target: 'answer', complexity: 'low', dependsOn: ['t1_1', 't1_2'] }
      ]));
      break;
  }
  return phases;
}

export function reindexTasks(plan) {
  if (!plan || !plan.phases) return;
  var oldToNewIdMap = {};
  var taskCounter = 1;
  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    if (phase.tasks) {
      for (var t = 0; t < phase.tasks.length; t++) {
        var task = phase.tasks[t];
        var oldId = task.id;
        var newId = String(taskCounter++);
        task.id = newId;
        oldToNewIdMap[oldId] = newId;
      }
    }
  }
  for (var p2 = 0; p2 < plan.phases.length; p2++) {
    var phase2 = plan.phases[p2];
    if (phase2.tasks) {
      for (var t2 = 0; t2 < phase2.tasks.length; t2++) {
        var task2 = phase2.tasks[t2];
        if (task2.dependsOn) {
          var newDeps = [];
          for (var d = 0; d < task2.dependsOn.length; d++) {
            var depId = task2.dependsOn[d];
            newDeps.push(oldToNewIdMap[depId] || depId);
          }
          task2.dependsOn = newDeps;
        }
      }
      phase2.parallelGroups = detectParallelGroups(phase2.tasks);
    }
  }
}

export function updatePhaseStatus(plan, phaseId) {
  for (var p = 0; p < plan.phases.length; p++) {
    if (plan.phases[p].id !== phaseId) continue;
    var phase = plan.phases[p];
    var allCompleted = true;
    var anyFailed = false;
    var anyActive = false;
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      if (task.status === 'failed') anyFailed = true;
      if (task.status === 'active') anyActive = true;
      if (task.status !== 'completed' && task.status !== 'skipped') allCompleted = false;
    }
    if (anyFailed) phase.status = 'failed';
    else if (allCompleted) phase.status = 'completed';
    else if (anyActive) phase.status = 'active';
    else phase.status = 'pending';
    break;
  }
}

function matchesTaskInstance(strId, lowerStr, numId, cleanTaskId, task, index, globalOrder, phaseOrder) {
  if (!task) return false;
  var tId = String(task.id || '').trim();
  var tDesc = String(task.description || '').trim().toLowerCase();
  var tOrder = task.order || globalOrder || (index + 1);
  if (tId === strId || tId.toLowerCase() === lowerStr) return true;
  if (!isNaN(numId) && numId > 0 && (tOrder === numId || (index + 1) === numId)) return true;
  var cleanTId = tId.toLowerCase().replace(/^(task[_\s]?|step[_\s]?|t)/, '');
  if (cleanTId && cleanTaskId && cleanTId === cleanTaskId) return true;
  if (cleanTId && !isNaN(Number(cleanTaskId)) && Number(cleanTId) === Number(cleanTaskId)) return true;
  if (tDesc && lowerStr && (tDesc === lowerStr || tDesc.includes(lowerStr) || lowerStr.includes(tDesc))) return true;
  var ptMatch = lowerStr.match(/^t?(\d+)[._-](\d+)$/);
  if (ptMatch) {
    var reqPhase = Number(ptMatch[1]);
    var reqTask = Number(ptMatch[2]);
    if (phaseOrder != null) {
      if (phaseOrder === reqPhase && ((index + 1) === reqTask || globalOrder === reqTask)) return true;
    } else if (globalOrder === reqTask || (index + 1) === reqTask) {
      return true;
    }
  }
  return false;
}

export function findTaskInPlan(plan, taskId) {
  if (!plan || taskId == null) return null;
  var strId = String(taskId).trim();
  var numId = Number(strId);
  var lowerStr = strId.toLowerCase();
  var cleanTaskId = lowerStr.replace(/^(task[_\s]?|step[_\s]?|t)/, '');

  if (plan.phases && Array.isArray(plan.phases)) {
    var globalIndex = 0;
    for (var p = 0; p < plan.phases.length; p++) {
      var phase = plan.phases[p];
      if (phase.tasks && Array.isArray(phase.tasks)) {
        for (var t = 0; t < phase.tasks.length; t++) {
          globalIndex++;
          if (matchesTaskInstance(strId, lowerStr, numId, cleanTaskId, phase.tasks[t], t, globalIndex, phase.order || (p + 1))) {
            return phase.tasks[t];
          }
        }
      }
    }
  }
  if (plan.steps && Array.isArray(plan.steps)) {
    for (var s = 0; s < plan.steps.length; s++) {
      if (matchesTaskInstance(strId, lowerStr, numId, cleanTaskId, plan.steps[s], s, s + 1, null)) {
        return plan.steps[s];
      }
    }
  }
  return null;
}

export function findPhaseByOrder(plan, order) {
  for (var p = 0; p < plan.phases.length; p++) {
    if (plan.phases[p].order === order) return plan.phases[p];
  }
  return null;
}

export function summarizePlan(plan) {
  var totalTasks = 0;
  var completedTasks = 0;
  var failedTasks = 0;
  var pendingTasks = 0;
  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    for (var t = 0; t < phase.tasks.length; t++) {
      totalTasks++;
      if (phase.tasks[t].status === 'completed') completedTasks++;
      else if (phase.tasks[t].status === 'failed') failedTasks++;
      else if (phase.tasks[t].status === 'pending' || phase.tasks[t].status === 'blocked') pendingTasks++;
    }
  }
  var sumComplexityLabel = (plan.complexity && plan.complexity.label) || 'low';
  return 'Phase ' + plan.phases.length + ' phases | ' + totalTasks + ' tasks | ' +
    completedTasks + ' done, ' + pendingTasks + ' pending, ' + failedTasks + ' failed | ' +
    'Complexity: ' + sumComplexityLabel + ' | ~' + (plan.estimatedIterations || 0) + ' iterations';
}
