// planStorage.js
// Manages pluggable plan storage, plan ID generation, and shared plan text utilities.
// Pure functions, traditional function declarations only.

// ==========================================
// PLAN STORAGE & SHARED UTILITIES
// ==========================================

export var VALID_PLAN_STATUSES = new Set(['draft', 'approved', 'in_progress', 'completed', 'failed', 'cancelled']);
export var VALID_TASK_STATUSES = new Set(['pending', 'active', 'completed', 'failed', 'skipped', 'blocked']);

var planStorage = {
  get: function fallbackGetPlan() { return null; },
  set: function fallbackSetPlan() {}
};

var legacyMigrator = null;

export function registerLegacyMigrator(fn) {
  legacyMigrator = typeof fn === 'function' ? fn : null;
}

export function generatePlanId() {
  return 'plan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
}

export function generateTaskId(phaseOrder, taskOrder) {
  return 't' + phaseOrder + '_' + taskOrder;
}

export function hasAnyKeyword(text, keywords) {
  for (var i = 0; i < keywords.length; i++) {
    if (text.indexOf(keywords[i]) !== -1) return true;
  }
  return false;
}

export function escapePlanText(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function setStorage(storage) {
  if (storage) planStorage = storage;
}

export function persistPlan(plan) {
  try {
    if (plan && plan.id) {
      planStorage.set(plan.id, plan);
    }
  } catch (e) {
    console.error('[PLAN ENGINE] Failed to persist plan:', e.message);
  }
}

export function loadPlan(planId) {
  try {
    var plan = planStorage.get(planId);
    if (!plan) return null;
    if (!plan.phases && plan.steps && legacyMigrator) {
      plan = legacyMigrator(plan);
    }
    return plan;
  } catch (e) {
    console.error('[PLAN ENGINE] Failed to load plan:', e.message);
    return null;
  }
}

export function loadAllActivePlans() {
  try {
    if (typeof planStorage.getAll === 'function') {
      return planStorage.getAll() || [];
    }
    return [];
  } catch (e) {
    console.debug('[PLAN ENGINE] loadAllActivePlans skipped:', e ? e.message : e);
    return [];
  }
}
