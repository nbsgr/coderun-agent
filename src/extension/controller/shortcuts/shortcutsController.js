// shortcutsController.js
// Pure controller routing keyboard shortcut load, save, and reset IPC requests.
// Pure functions, traditional function declarations only.

import * as km from '../../manager/keybindingsManager.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// KEYBOARD SHORTCUTS CONTROLLER
// ==========================================

export function handleLoadKeybindings(webview, extensionContext) {
  if (!webview || typeof webview.postMessage !== 'function') return;
  try {
    var payload = km.getKeybindingsPayload(extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsLoaded',
      bindings: payload.bindings,
      prefs: payload.prefs,
      defaults: payload.defaults,
      defaultPrefs: payload.defaultPrefs,
      catalog: payload.catalog
    }, '[KEYBINDINGS]');
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to load keybindings:', err ? err.message : err);
  }
}

export async function handleSaveKeybindings(message, webview, extensionContext) {
  try {
    var payload = await km.saveKeybindingsPayload(
      extensionContext,
      message && message.bindings,
      message && message.prefs
    );
    wr.postWebviewMessage(webview, {
      type: 'keybindingsSaved',
      success: true,
      bindings: payload.bindings,
      prefs: payload.prefs,
      defaults: payload.defaults,
      defaultPrefs: payload.defaultPrefs,
      catalog: payload.catalog
    }, '[KEYBINDINGS]');
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to save keybindings:', err ? err.message : err);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsSaved',
      success: false,
      error: err ? err.message : 'Failed to save keybindings'
    }, '[KEYBINDINGS]');
  }
}

export async function handleResetKeybindings(message, webview, extensionContext) {
  try {
    var actionId = message && message.actionId ? String(message.actionId) : '';
    var payload = await km.resetKeybindingsPayload(extensionContext, actionId);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsSaved',
      success: true,
      reset: true,
      actionId: actionId || null,
      bindings: payload.bindings,
      prefs: payload.prefs,
      defaults: payload.defaults,
      defaultPrefs: payload.defaultPrefs,
      catalog: payload.catalog
    }, '[KEYBINDINGS]');
  } catch (err) {
    console.error('[KEYBINDINGS] Failed to reset keybindings:', err ? err.message : err);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsSaved',
      success: false,
      error: err ? err.message : 'Failed to reset keybindings'
    }, '[KEYBINDINGS]');
  }
}
