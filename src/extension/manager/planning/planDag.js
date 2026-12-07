// planDag.js
// Computes task dependency execution graphs, critical paths, parallel task groups, ready/blocked tasks.
// Pure functions, traditional function declarations only.

import * as ps from './planStorage.js';
import * as pb from './phaseBuilder.js';

// ==========================================
// PLAN DAG, CRITICAL PATH & TASK QUERIES
// ==========================================

function dfsPath(nodes, visited, longest, currentPath, nodeId) {
  if (visited[nodeId]) return longest;
  visited[nodeId] = true;
  currentPath.push(nodeId);
  var successors = nodes[nodeId] ? nodes[nodeId].successors : [];
  if (successors.length === 0) {
    if (currentPath.length > longest.length) {
      longest = currentPath.slice();
    }
  } else {
    for (var i = 0; i < successors.length; i++) {
      longest = dfsPath(nodes, visited, longest, currentPath, successors[i]);
    }
  }
  currentPath.pop();
  visited[nodeId] = false;
  return longest;
}

function findCriticalPath(nodes, entryPoints) {
  var longest = [];
  var visited = {};
  for (var e = 0; e < entryPoints.length; e++) {
    longest = dfsPath(nodes, visited, longest, [], entryPoints[e]);
  }
  return longest;
}

export function buildExecutionGraph(phases) {
  var nodes = {};
  var entryPoints = [];
  var allTaskIds = [];

  for (var p = 0; p < phases.length; p++) {
    var phase = phases[p];
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      allTaskIds.push(task.id);
      if (!nodes[task.id]) {
        nodes[task.id] = { predecessors: [], successors: [] };
      }
      if (task.dependsOn && task.dependsOn.length) {
        for (var d = 0; d < task.dependsOn.length; d++) {
          var depId = task.dependsOn[d];
          if (!nodes[depId]) nodes[depId] = { predecessors: [], successors: [] };
          nodes[task.id].predecessors.push(depId);
          nodes[depId].successors.push(task.id);
        }
      }
    }
  }

  for (var n in nodes) {
    if (nodes[n].predecessors.length === 0 && allTaskIds.indexOf(n) !== -1) {
      entryPoints.push(n);
    }
  }

  var criticalPath = findCriticalPath(nodes, entryPoints);
  return {
    nodes: nodes,
    entryPoints: entryPoints,
    criticalPath: criticalPath,
    depth: criticalPath.length
  };
}

export function getExecutionGraph(planId) {
  var plan = ps.loadPlan(planId);
  return plan ? plan.executionGraph : null;
}

export function getReadyTasksFromPlan(plan) {
  var ready = [];
  if (!plan || !plan.phases) return ready;
  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    if (phase.status === 'completed' || phase.status === 'skipped') continue;
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      if (task.status !== 'pending' && task.status !== 'blocked') continue;
      var depsMet = true;
      if (task.dependsOn && task.dependsOn.length) {
        for (var d = 0; d < task.dependsOn.length; d++) {
          var depTask = pb.findTaskInPlan(plan, task.dependsOn[d]);
          if (!depTask || depTask.status !== 'completed') {
            depsMet = false;
            break;
          }
        }
      }
      if (depsMet) {
        ready.push(task);
      }
    }
  }
  return ready;
}

export function getReadyTasks(planId) {
  var plan = ps.loadPlan(planId);
  if (!plan) return [];
  return getReadyTasksFromPlan(plan);
}

export function getBlockedTasksFromPlan(plan) {
  var blocked = [];
  if (!plan || !plan.phases) return blocked;
  for (var p = 0; p < plan.phases.length; p++) {
    var phase = plan.phases[p];
    for (var t = 0; t < phase.tasks.length; t++) {
      var task = phase.tasks[t];
      if (task.status === 'blocked') {
        blocked.push(task);
      } else if (task.status === 'pending' && task.dependsOn && task.dependsOn.length) {
        var anyDepFailed = false;
        var anyDepPending = false;
        for (var d = 0; d < task.dependsOn.length; d++) {
          var depTask = pb.findTaskInPlan(plan, task.dependsOn[d]);
          if (!depTask || depTask.status === 'failed' || depTask.status === 'skipped') {
            anyDepFailed = true;
          } else if (depTask.status !== 'completed') {
            anyDepPending = true;
          }
        }
        if (anyDepFailed) {
          task.status = 'blocked';
          blocked.push(task);
        } else if (anyDepPending) {
          blocked.push(task);
        }
      }
    }
  }
  return blocked;
}

export function getBlockedTasks(planId) {
  var plan = ps.loadPlan(planId);
  if (!plan) return [];
  return getBlockedTasksFromPlan(plan);
}
