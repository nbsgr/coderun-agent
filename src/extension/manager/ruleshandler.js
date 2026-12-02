// ruleshandler.js (extension side)
// Handles global and workspace rules loading and saving
// Strict traditional function declarations only

import { getWorkspaceFolder } from '../context/workspaceContext.js';
import * as rulesLoader from '../context/rulesLoader.js';

function safePostRules(webview, payload) {
  if (webview && typeof webview.postMessage === 'function') {
    try {
      webview.postMessage(payload);
    } catch (postErr) {
      console.debug('[RULES] PostMessage skipped:', postErr ? postErr.message : postErr);
    }
  }
}

export async function handleLoadRules(message, webview) {
  var wsPath = getWorkspaceFolder();
  var paths = rulesLoader.getRulesPaths(wsPath);
  try {
    var globalRules = await rulesLoader.readRulesFile(paths.globalPath);
    var workspaceRules = wsPath ? await rulesLoader.readRulesFile(paths.workspacePath) : '';
    safePostRules(webview, {
      type: 'rulesLoaded',
      globalRules: globalRules,
      workspaceRules: workspaceRules,
      globalPath: paths.globalPath,
      workspacePath: paths.workspacePath,
      hasWorkspace: Boolean(wsPath)
    });
  } catch (err) {
    console.error('[RULES] Failed to load rules:', err ? err.message : err);
    safePostRules(webview, {
      type: 'rulesLoaded',
      globalRules: '',
      workspaceRules: '',
      globalPath: paths.globalPath,
      workspacePath: paths.workspacePath,
      hasWorkspace: Boolean(wsPath),
      error: err ? err.message : 'Failed to load rules'
    });
  }
}

export async function handleSaveRules(message, webview) {
  if (!message || typeof message !== 'object') return;
  var level = message.level;
  if (level !== 'global' && level !== 'workspace') {
    safePostRules(webview, { type: 'rulesSaved', level: level || '', success: false, error: 'Invalid rules level' });
    return;
  }
  var wsPath = getWorkspaceFolder();
  var paths = rulesLoader.getRulesPaths(wsPath);
  var targetPath = level === 'global' ? paths.globalPath : paths.workspacePath;
  if (!targetPath) {
    safePostRules(webview, { type: 'rulesSaved', level: level, success: false, error: 'No workspace folder open' });
    return;
  }

  try {
    await rulesLoader.writeRulesFile(targetPath, typeof message.content === 'string' ? message.content : String(message.content || ''));
    safePostRules(webview, {
      type: 'rulesSaved',
      level: level,
      success: true
    });
  } catch (err) {
    console.error('[RULES] Failed to save rules:', err ? err.message : err);
    safePostRules(webview, {
      type: 'rulesSaved',
      level: level,
      success: false,
      error: err ? err.message : 'Unknown error'
    });
  }
}
