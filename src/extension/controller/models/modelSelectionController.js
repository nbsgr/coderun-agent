// modelSelectionController.js
// Pure controller routing saveSelectedModel and savePinnedModels IPC messages to modelPreferenceService.
// Pure functions, traditional function declarations only.

import * as mp from '../../manager/models/modelPreferenceService.js';

// ==========================================
// MODEL PREFERENCES CONTROLLER
// ==========================================

export function handleSaveSelectedModel(message, webview, extensionContext) {
  return mp.saveSelectedModelPreference(message, webview, extensionContext);
}

export function handleSavePinnedModels(message, extensionContext) {
  return mp.savePinnedModelPreferences(message, extensionContext);
}
