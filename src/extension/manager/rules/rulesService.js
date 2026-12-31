// rulesService.js
// Loads and saves global and workspace agent rules files.
// Pure functions, traditional function declarations only.

import * as vs from 'vscode';
import * as pi from '../../context/workspace/projectInstructions.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as rl from '../../context/workspace/rulesLoader.js';

// ==========================================
// RULES FILE LOAD & SAVE SERVICE
// ==========================================

export async function loadAllRulesPayload() {
  var wsPath = wc.getWorkspaceFolder();
  var paths = rl.getRulesPaths(wsPath);
  try {
    var globalRules = await rl.readRulesFile(paths.globalPath);
    var workspaceRules = wsPath ? await rl.readRulesFile(paths.workspacePath) : '';
    return {
      type: 'rulesLoaded',
      instructionSources: await pi.sources(wsPath, vs.window?.activeTextEditor?.document?.uri?.fsPath),
      globalRules: globalRules,
      workspaceRules: workspaceRules,
      globalPath: paths.globalPath,
      workspacePath: paths.workspacePath,
      hasWorkspace: Boolean(wsPath)
    };
  } catch (err) {
    console.error('[RULES] Failed to load rules:', err ? err.message : err);
    return {
      type: 'rulesLoaded',
      globalRules: '',
      workspaceRules: '',
      globalPath: paths.globalPath,
      workspacePath: paths.workspacePath,
      hasWorkspace: Boolean(wsPath),
      error: err ? err.message : 'Failed to load rules'
    };
  }
}

export async function saveRulesByLevel(level, content) {
  if (level !== 'global' && level !== 'workspace') {
    return { type: 'rulesSaved', level: level || '', success: false, error: 'Invalid rules level' };
  }
  var wsPath = wc.getWorkspaceFolder();
  var paths = rl.getRulesPaths(wsPath);
  var targetPath = level === 'global' ? paths.globalPath : paths.workspacePath;
  if (!targetPath) {
    return { type: 'rulesSaved', level: level, success: false, error: 'No workspace folder open' };
  }
  try {
    await rl.writeRulesFile(targetPath, typeof content === 'string' ? content : String(content || ''));
    return { type: 'rulesSaved', level: level, success: true };
  } catch (err) {
    console.error('[RULES] Failed to save rules:', err ? err.message : err);
    return { type: 'rulesSaved', level: level, success: false, error: err ? err.message : 'Unknown error' };
  }
}
