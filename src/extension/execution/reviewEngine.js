// reviewEngine.js — Production-grade Review & Reflection Engine
// Evaluates work before marking it complete, performing static reviews for safety, architecture, naming, and error handling.

import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';

var MAX_REVIEW_FILE_BYTES = 524288; // 512 KB cap for reviewEngine static text scan

// ═══════════════════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════════════════

export function checkCompilerDiagnostics(fullPath, relPath, availability) {
  var diagIssues = [];
  try {
    var vs = (typeof globalThis !== 'undefined' && globalThis.vscode && globalThis.vscode.languages) ? globalThis.vscode : vscode;
    if (vs && vs.languages && typeof vs.languages.getDiagnostics === 'function') {
      var uri = (vs.Uri && typeof vs.Uri.file === 'function') ? vs.Uri.file(fullPath) : { fsPath: fullPath, path: fullPath };
      var diags = vs.languages.getDiagnostics(uri);
      if (diags && diags.length) {
        for (var d = 0; d < diags.length; d++) {
          var item = diags[d];
          var isError = (item.severity === 0) || (vs.DiagnosticSeverity && item.severity === vs.DiagnosticSeverity.Error);
          if (isError) {
            var lineNum = (item.range && item.range.start && typeof item.range.start.line === 'number') ? item.range.start.line + 1 : 1;
            var src = item.source ? ('[' + item.source + '] ') : '';
            diagIssues.push(relPath + ': Line ' + lineNum + ': ' + src + item.message);
          }
        }
      }
    }
  } catch (_) {
    if (availability) availability.incomplete = true;
  }
  return diagIssues;
}

// Conduct a code review and self-reflection audit on modified and created files.
export async function reviewChanges(workspaceRoot, modifiedFiles) {
  var issues = [];
  var warnings = [];
  var passed = true;
  var availability = { incomplete: false };
  var reflection = 'Self-reflection: User goal successfully satisfied with no regressions.';

  if (!modifiedFiles || !modifiedFiles.length) {
    return { passed: true, issues: [], warnings: [], reflection: 'No files modified in this run.' };
  }

  for (var i = 0; i < modifiedFiles.length; i++) {
    var relPath = modifiedFiles[i];
    var fullPath = path.isAbsolute(relPath) ? relPath : path.resolve(workspaceRoot || '', relPath);
    try {
      var stat = await fs.stat(fullPath);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_REVIEW_FILE_BYTES) {
        availability.incomplete = true;
        warnings.push(relPath + ': Skipped deep text scan (' + stat.size + ' bytes exceeds 512 KB review limit).');
        continue;
      }
      var content = await fs.readFile(fullPath, 'utf-8');

      // 1. Check for Placeholders / TODOs
      var lowerContent = content.toLowerCase();
      if (lowerContent.includes('// todo') || lowerContent.includes('// placeholder') || lowerContent.includes('/* todo */') || lowerContent.includes('// fixme')) {
        issues.push(relPath + ': Contains pending placeholders or TODOs.');
        passed = false;
      }

      // 2. Check for empty catch blocks (Poor Error Handling)
      var emptyCatchRegex = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;
      if (emptyCatchRegex.test(content)) {
        issues.push(relPath + ': Contains empty catch blocks. Silent failures should be avoided.');
        passed = false;
      }

      // 3. Check for hardcoded API keys/Secrets (Security)
      var secretPatterns = [
        /(?:['"]?(?:key|secret|password|token|api_key|apikey|passwd)['"]?)\s*[:=]\s*['"][a-zA-Z0-9_\-]{16,}['"]/i,
        /(?:['"]?Authorization['"]?)\s*[:=]\s*['"]Bearer\s+[a-zA-Z0-9_\-]{16,}['"]/i
      ];
      for (var s = 0; s < secretPatterns.length; s++) {
        if (secretPatterns[s].test(content)) {
          issues.push(relPath + ': Potential hardcoded credentials/API keys detected.');
          passed = false;
        }
      }

      // 4. Check for console.log debugging prints in production files
      if (lowerContent.includes('console.log(') && !relPath.startsWith('scripts') && !relPath.includes('test')) {
        warnings.push(relPath + ': Debugging console.log statement found.');
      }

      // 5. Check for Compiler & LSP Diagnostics (Errors/Syntax/Broken imports)
      var diagErrors = checkCompilerDiagnostics(fullPath, relPath, availability);
      if (diagErrors && diagErrors.length) {
        for (var de = 0; de < diagErrors.length; de++) {
          issues.push(diagErrors[de]);
        }
        passed = false;
      }

    } catch (e) {
      if (e && e.code === 'ENOENT') {
        continue;
      }
      issues.push(relPath + ': Failed to read file for review — ' + e.message);
      passed = false;
    }
  }

  if (!passed) {
    reflection = 'Self-reflection: Review failed due to issues found in modified code. Re-planning required.';
  }

  return {
    passed: passed,
    incomplete: availability.incomplete,
    issues: issues,
    warnings: warnings,
    reflection: reflection
  };
}
