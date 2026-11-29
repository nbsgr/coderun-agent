// keybindingshandler.js (extension handler tier)
// Handles load, save, and reset IPC requests for customizable keyboard shortcuts.
// Pure functions, traditional function declarations only.

import * as keybindingsManager from './keybindingsManager.js';

export function handleLoadKeybindings(webview, extensionContext) {
  if (!webview || typeof webview.postMessage !== 'function') return;
  try {
    var payload = keybindingsManager.getKeybindingsPayload(extensionContext);
    webview.postMessage({
      type: 'keybindingsLoaded',
      bindings: payload.bindings,
      prefs: payload.prefs,
      defaults: payload.defaults,
      defaultPrefs: payload.defaultPrefs,
      catalog: payload.catalog
    });
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to load keybindings:', err ? err.message : err);
  }
}

export async function handleSaveKeybindings(message, webview, extensionContext) {
  try {
    var payload = await keybindingsManager.saveKeybindingsPayload(
      extensionContext,
      message && message.bindings,
      message && message.prefs
    );
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'keybindingsSaved',
        success: true,
        bindings: payload.bindings,
        prefs: payload.prefs,
        defaults: payload.defaults,
        defaultPrefs: payload.defaultPrefs,
        catalog: payload.catalog
      });
    }
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to save keybindings:', err ? err.message : err);
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'keybindingsSaved',
        success: false,
        error: err ? err.message : 'Failed to save keybindings'
      });
    }
  }
}

export async function handleResetKeybindings(message, webview, extensionContext) {
  try {
    var actionId = message && message.actionId ? String(message.actionId) : '';
    var payload = await keybindingsManager.resetKeybindingsPayload(extensionContext, actionId);
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'keybindingsSaved',
        success: true,
        reset: true,
        actionId: actionId || null,
        bindings: payload.bindings,
        prefs: payload.prefs,
        defaults: payload.defaults,
        defaultPrefs: payload.defaultPrefs,
        catalog: payload.catalog
      });
    }
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to reset keybindings:', err ? err.message : err);
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'keybindingsSaved',
        success: false,
        error: err ? err.message : 'Failed to reset keybindings'
      });
    }
  }
}
