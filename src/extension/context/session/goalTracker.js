// goalTracker.js — Production-grade Goal Tracking Engine (Session Scoped)
// Tracks parent goals, subgoals, active tasks, completion rate, and syncs with planning & memory.

import * as projectKnowledge from '../knowledge/projectKnowledge.js';
import * as runtime from '../../agents/state/runtime.js';
import * as memoryManager from './memoryManager.js';

var GOALS_KEY = 'mem_goals_';
var _goalCacheBySession = {};

function loadGoals(sessionId) {
  var sid = sessionId || 'default';
  if (_goalCacheBySession[sid]) {
    return _goalCacheBySession[sid];
  }
  var raw = projectKnowledge.getSetting(GOALS_KEY + sid);
  if (!raw) return { primaryGoal: '', subgoals: [], activeTaskId: '' };
  try {
    var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    _goalCacheBySession[sid] = parsed;
    return parsed;
  } catch (parseErr) {
    console.debug('[CONTEXT] Goal parse fallback:', parseErr ? parseErr.message : parseErr);
    return { primaryGoal: '', subgoals: [], activeTaskId: '' };
  }
}

function saveGoals(data, sessionId) {
  var sid = sessionId || 'default';
  _goalCacheBySession[sid] = data;
  projectKnowledge.setSetting(GOALS_KEY + sid, JSON.stringify(data));
  try {
    var pct = calculateCompletionRate(data.subgoals);
    runtime.setMemory('goal_completion_pct', pct, sid);
    runtime.setMemory('active_task_id', data.activeTaskId, sid);
  } catch (rtErr) {
    console.debug('[CONTEXT] Runtime goal telemetry skipped:', rtErr ? rtErr.message : rtErr);
  }
}

function calculateCompletionRate(subgoals) {
  if (!subgoals || !subgoals.length) return 0;
  var completed = 0;
  for (var i = 0; i < subgoals.length; i++) {
    if (subgoals[i].status === 'completed') {
      completed++;
    }
  }
  return Math.round((completed / subgoals.length) * 100);
}

// ═══════════════════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════════════════

export function initGoals(primaryGoal, sessionId) {
  var sid = sessionId || 'default';
  var data = {
    primaryGoal: primaryGoal || '',
    subgoals: [],
    activeTaskId: ''
  };
  saveGoals(data, sid);
  memoryManager.setCurrentGoal(primaryGoal, sid);
}

export function syncWithPlan(plan, sessionId) {
  if (!plan) return;
  var sid = sessionId || plan.sessionId || 'default';
  var data = loadGoals(sid);
  data.primaryGoal = plan.goal || data.primaryGoal;

  var subgoals = [];
  if (plan.phases) {
    for (var pi = 0; pi < plan.phases.length; pi++) {
      var phase = plan.phases[pi];
      if (phase.tasks) {
        for (var ti = 0; ti < phase.tasks.length; ti++) {
          var t = phase.tasks[ti];
          subgoals.push({
            id: t.id,
            text: t.description,
            status: t.status || 'pending',
            phaseName: phase.name
          });
        }
      }
    }
  } else if (plan.steps) {
    for (var s = 0; s < plan.steps.length; s++) {
      var step = plan.steps[s];
      subgoals.push({
        id: String(step.id || step.order || s + 1),
        text: step.description,
        status: step.status || 'pending',
        phaseName: 'Execution Checklist'
      });
    }
  }

  data.subgoals = subgoals;
  var active = null;
  for (var i = 0; i < subgoals.length; i++) {
    var status = subgoals[i].status;
    if (status === 'active' || status === 'in_progress') {
      active = subgoals[i];
      break;
    }
  }
  if (!active) {
    for (var j = 0; j < subgoals.length; j++) {
      if (subgoals[j].status === 'pending') {
        active = subgoals[j];
        break;
      }
    }
  }
  if (active) data.activeTaskId = active.id;
  saveGoals(data, sid);
}

export function updateGoalStatus(goalId, status, sessionId, description) {
  var sid = sessionId || 'default';
  var data = loadGoals(sid);
  var goal = null;
  var targetId = String(goalId || '').trim();

  for (var i = 0; i < data.subgoals.length; i++) {
    if (String(data.subgoals[i].id).trim() === targetId) {
      goal = data.subgoals[i];
      break;
    }
  }

  // Fallback by description matching if ID didn't match directly
  if (!goal && description) {
    var lowerDesc = String(description).toLowerCase().trim();
    for (var di = 0; di < data.subgoals.length; di++) {
      var subText = String(data.subgoals[di].text || '').toLowerCase().trim();
      if (subText === lowerDesc || subText.includes(lowerDesc) || lowerDesc.includes(subText)) {
        goal = data.subgoals[di];
        break;
      }
    }
  }

  if (goal) {
    goal.status = status;
    var effectiveGoalId = goal.id;
    if (status === 'active' || status === 'in_progress') {
      data.activeTaskId = effectiveGoalId;
    } else if (data.activeTaskId === effectiveGoalId && (status === 'completed' || status === 'failed' || status === 'skipped')) {
      var next = null;
      for (var k = 0; k < data.subgoals.length; k++) {
        var st = data.subgoals[k].status;
        if (st === 'active' || st === 'in_progress') {
          next = data.subgoals[k];
          break;
        }
      }
      if (!next) {
        for (var m = 0; m < data.subgoals.length; m++) {
          if (data.subgoals[m].status === 'pending') {
            next = data.subgoals[m];
            break;
          }
        }
      }
      data.activeTaskId = next ? next.id : '';
    }
    saveGoals(data, sid);
  }
}

export function hasGoals(sessionId) {
  var data = loadGoals(sessionId);
  return Boolean(data.primaryGoal || (data.subgoals && data.subgoals.length > 0));
}

export function getActiveTask(sessionId) {
  return loadGoals(sessionId).activeTaskId;
}

export function getCompletionPercentage(sessionId) {
  return calculateCompletionRate(loadGoals(sessionId).subgoals);
}

export function getStatusReport(sessionId) {
  var sid = sessionId || 'default';
  var activePlan = runtime.getCurrentPlan(sid);
  if (activePlan && activePlan.phases) {
    var allTasks = [];
    for (var pi = 0; pi < activePlan.phases.length; pi++) {
      var phase = activePlan.phases[pi];
      if (phase.tasks) {
        for (var ti = 0; ti < phase.tasks.length; ti++) {
          allTasks.push({
            id: phase.tasks[ti].id,
            status: phase.tasks[ti].status,
            description: phase.tasks[ti].description,
            phaseName: phase.name
          });
        }
      }
    }

    var completedCount = 0;
    var activeTask = null;
    for (var i = 0; i < allTasks.length; i++) {
      if (allTasks[i].status === 'completed') {
        completedCount++;
      }
      if (!activeTask && (allTasks[i].status === 'active' || allTasks[i].status === 'in_progress')) {
        activeTask = allTasks[i];
      }
    }
    var pct = allTasks.length ? Math.round((completedCount / allTasks.length) * 100) : 0;

    var statusLineText = activeTask
      ? activeTask.description
      : ((allTasks.length > 0 && completedCount === allTasks.length) ? 'All tasks completed' : 'Pending tasks remaining');

    var lines = ['## GOAL PROGRESS REPORT'];
    lines.push('Primary Goal: ' + (activePlan.goal || ''));
    lines.push('Plan ID: ' + activePlan.id);
    lines.push('Completion Rate: ' + pct + '%');
    lines.push('Active Task: ' + (activeTask ? '#' + activeTask.id : 'None'));
    lines.push('Status: ' + statusLineText);

    if (allTasks.length) {
      lines.push('\nTasks:');
      for (var j = 0; j < allTasks.length; j++) {
        var t = allTasks[j];
        var isCurActive = t.status === 'active' || t.status === 'in_progress';
        var mark = t.status === 'completed' ? '[x]' : t.status === 'failed' ? '[!]' : isCurActive ? '[→]' : '[ ]';
        lines.push('  ' + mark + ' #' + t.id + ' (' + t.status + '): ' + t.description + ' [' + t.phaseName + ']');
      }
    }
    return lines.join('\n');
  }

  var data = loadGoals(sid);
  var lines2 = ['## GOAL PROGRESS REPORT'];
  lines2.push('Primary Goal: ' + data.primaryGoal);
  lines2.push('Completion Rate: ' + calculateCompletionRate(data.subgoals) + '%');
  lines2.push('Active Task: ' + (data.activeTaskId ? '#' + data.activeTaskId : 'None'));

  if (data.subgoals.length) {
    lines2.push('\nTasks:');
    for (var k = 0; k < data.subgoals.length; k++) {
      var g = data.subgoals[k];
      var mark2 = g.status === 'completed' ? '[x]' : g.status === 'failed' ? '[!]' : '[ ]';
      lines2.push('  ' + mark2 + ' #' + g.id + ' (' + g.status + '): ' + g.text);
    }
  }
  return lines2.join('\n');
}

export function clear(sessionId) {
  var sid = sessionId || 'default';
  delete _goalCacheBySession[sid];
  projectKnowledge.setSetting(GOALS_KEY + sid, null);
}
