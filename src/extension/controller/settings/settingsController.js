// settingsController.js
// Pure controller routing getSettings and saveSettings IPC messages to settings managers.
// Pure functions, traditional function declarations only.

import * as rs from '../../manager/settings/readSettingsService.js';
import * as ss from '../../manager/settings/saveSettingsService.js';

// ==========================================
// SETTINGS CONTROLLER
// ==========================================

export function sendCurrentSettings(webview, extensionContext) {
  return rs.sendCurrentSettings(webview, extensionContext);
}

export function handleSaveSettings(message, webview, extensionContext, statusBarItem) {
  return ss.saveSettings(message, webview, extensionContext, statusBarItem);
}
