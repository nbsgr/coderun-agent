// rulesLoader.js — Loads .coderunrules files from global and workspace locations
// Returns concatenated rules string for injection into the system prompt.

import * as instructions from './projectInstructions.js';
import * as rf from '../../repository/rules/rulesFileRepo.js';

var _cache = { workspace: '', content: '', timestamp: 0 };
var CACHE_TTL = 30000;

async function safeRead(filePath) {
  return await rf.readRulesFile(filePath);
}

export async function loadRules(workspace) {
  var ws = typeof workspace === 'string' ? workspace : (workspace && (workspace.fsPath || workspace.workspace || workspace.path || '')) || '';
  var now = Date.now();
  if (_cache.workspace === ws && (now - _cache.timestamp) < CACHE_TTL) {
    return [_cache.content, await instructions.describe(ws)].filter(Boolean).join('\n\n');
  }

  var sections = [];
  var paths = rf.resolveRulesPaths(ws);

  // 1. Global rules: ~/.coderun/rules
  var globalContent = await safeRead(paths.globalPath);
  if (globalContent && globalContent.trim()) {
    sections.push('## GLOBAL USER RULES\n' + globalContent.trim());
  }

  // 2. Workspace rules: workspace/.coderunrules
  if (ws && paths.workspacePath) {
    var wsContent = await safeRead(paths.workspacePath);
    if (wsContent && wsContent.trim()) {
      sections.push('## PROJECT RULES\n' + wsContent.trim());
    }
  }

  var result = sections.length ? sections.join('\n\n') : '';
  _cache = { workspace: ws, content: result, timestamp: now };
  return [result, await instructions.describe(ws)].filter(Boolean).join('\n\n');
}

export async function readRulesFile(filePath) {
  return await safeRead(filePath);
}

export async function writeRulesFile(filePath, content) {
  await rf.writeRulesFile(filePath, content);
  invalidateCache();
}

export function getRulesPaths(workspace) {
  return rf.resolveRulesPaths(workspace);
}

export function invalidateCache() {
  _cache = { workspace: '', content: '', timestamp: 0 };
}
