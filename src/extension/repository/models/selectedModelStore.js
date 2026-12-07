// ==========================================
// SELECTED MODEL AND PROVIDER REPOSITORY
// ==========================================

var SELECTED_MODEL_KEY = 'coderun_selected_model';
var SELECTED_PROVIDER_KEY = 'coderun_selected_provider';

// Read currently selected model id from globalState
export function getSelectedModel(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return '';
  }
  return context.globalState.get(SELECTED_MODEL_KEY, '') || '';
}

// Persist selected model id to globalState
export async function setSelectedModel(context, model) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function') {
    return false;
  }
  await context.globalState.update(SELECTED_MODEL_KEY, model || '');
  return true;
}

// Read currently selected provider name from globalState
export function getSelectedProvider(context) {
  if (!context || !context.globalState || typeof context.globalState.get !== 'function') {
    return '';
  }
  return context.globalState.get(SELECTED_PROVIDER_KEY, '') || '';
}

// Persist selected provider name to globalState
export async function setSelectedProvider(context, provider) {
  if (!context || !context.globalState || typeof context.globalState.update !== 'function') {
    return false;
  }
  await context.globalState.update(SELECTED_PROVIDER_KEY, provider || '');
  return true;
}
