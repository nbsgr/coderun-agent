// ==========================================
// PINNED MODELS REPOSITORY
// ==========================================

var PINNED_MODELS_KEY = 'coderun_pinned_models';

// Read pinned models map from globalState
export function getPinnedModels(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return {};
  }
  return context.globalState.get(PINNED_MODELS_KEY, {}) || {};
}

// Save pinned models map to globalState
export async function savePinnedModels(context, pinnedModels) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function' || !pinnedModels) {
    return false;
  }
  await context.globalState.update(PINNED_MODELS_KEY, pinnedModels);
  return true;
}
