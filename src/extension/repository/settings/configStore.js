// ==========================================
// EXTENSION SETTINGS CONFIGURATION STORE
// ==========================================

import * as vscode from 'vscode';

// Read the raw VS Code configuration section for coderun
export function getCoderunWorkspaceConfig() {
  // Guard mock or headless environments without vscode.workspace
  if (!vscode || !vscode.workspace || typeof vscode.workspace.getConfiguration !== 'function') {
    return null;
  }
  return vscode.workspace.getConfiguration('coderun');
}

// A repository's settings must never authorize sending its contents elsewhere.
export function readFallbackPolicy() {
  var settings = getCoderunWorkspaceConfig();
  var mode = settings?.inspect?.('providerFallback')?.globalValue;
  var targets = settings?.inspect?.('fallbackTargets')?.globalValue;
  if (!['ask', 'automatic'].includes(mode) || !Array.isArray(targets)) return null;
  return { mode, targets: targets.slice(0, 8) };
}

// Update a single VS Code setting key under coderun
export async function updateCoderunSetting(key, value, target) {
  var cfg = getCoderunWorkspaceConfig();
  if (!cfg || typeof cfg.update !== 'function') {
    return false;
  }
  var resolvedTarget = target || (vscode.ConfigurationTarget && vscode.ConfigurationTarget.Global) || 1;
  await cfg.update(key, value, resolvedTarget);
  return true;
}

// Update multiple VS Code setting keys under coderun
export async function updateCoderunSettings(settings, target) {
  var cfg = getCoderunWorkspaceConfig();
  if (!cfg || typeof cfg.update !== 'function' || !settings) {
    return false;
  }
  var resolvedTarget = target || (vscode.ConfigurationTarget && vscode.ConfigurationTarget.Global) || 1;
  for (var key in settings) {
    await cfg.update(key, settings[key], resolvedTarget);
  }
  return true;
}
