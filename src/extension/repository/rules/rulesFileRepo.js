// ==========================================
// USER AND WORKSPACE RULES FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import * as os from 'os';

var RULES_FILENAME = '.coderunrules';
var GLOBAL_DIR = '.coderun';

// Resolve canonical global (~/.coderun/rules) and workspace (.coderunrules) file paths
export function resolveRulesPaths(workspace) {
  var globalPath = path.join(os.homedir(), GLOBAL_DIR, 'rules');
  var workspacePath = workspace ? path.join(workspace, RULES_FILENAME) : '';
  return { globalPath: globalPath, workspacePath: workspacePath };
}

// Safely read a UTF-8 rules file or return empty string if absent
export async function readRulesFile(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return '';
  }
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (err) {
    console.warn('[REPO:RULES] Failed reading rules file:', err ? err.message : err);
    return '';
  }
}

// Ensure parent directory exists and write rules content to disk
export async function writeRulesFile(filePath, content) {
  var dir = path.dirname(filePath);
  if (!existsSync(dir)) {
    await fs.mkdir(dir, { recursive: true });
  }
  await fs.writeFile(filePath, content || '', 'utf-8');
}
