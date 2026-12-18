// shellDetector.js
// Detects host platform/shell, resolves terminal instances, CWD helpers, and git pager suppression.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as ps from '../../tools/pathSecurity.js';
import * as ss from './sessionStore.js';

// ==========================================
// SHELL & TERMINAL INSTANCE DETECTION
// ==========================================

function guessShellFromEnv() {
  var platform = process.platform;
  if (platform === 'win32') {
    try {
      if (process.env.PSModulePath) return 'powershell';
    } catch (psErr) {
      console.debug('[TERMINAL] PSModulePath check skipped:', psErr ? psErr.message : psErr);
    }
    if (process.env.SHELL) {
      var sh = path.basename(process.env.SHELL).toLowerCase();
      if (sh.includes('bash')) return 'bash (Git Bash)';
      if (sh.includes('zsh')) return 'zsh';
    }
    try {
      var comspec = process.env.COMSPEC || '';
      if (comspec.toLowerCase().includes('cmd')) return 'cmd';
    } catch (cmdErr) {
      console.debug('[TERMINAL] COMSPEC check skipped:', cmdErr ? cmdErr.message : cmdErr);
    }
    return 'powershell';
  }
  if (platform === 'darwin') {
    return process.env.SHELL ? path.basename(process.env.SHELL) : 'zsh';
  }
  // Inside WSL the extension already runs on Linux. Use its local shell.
  return process.env.SHELL ? path.basename(process.env.SHELL) : 'bash';
}

export function detectShellName(terminal) {
  try {
    var vscodeShell = vscode.env?.shell || '';
    if (vscodeShell) {
      var shellName = path.basename(vscodeShell).toLowerCase();
      if (shellName.includes('powershell') || shellName.includes('pwsh')) return 'powershell';
      if (shellName.includes('cmd')) return 'cmd';
      if (shellName.includes('bash')) return 'bash';
      if (shellName.includes('zsh')) return 'zsh';
      if (shellName.includes('fish')) return 'fish';
      if (shellName.includes('wsl')) return 'wsl';
    }
  } catch (shErr) {
    console.debug('[TERMINAL] VS Code shell read skipped:', shErr ? shErr.message : shErr);
  }

  if (!terminal) return guessShellFromEnv();
  try {
    var creationOptions = terminal.creationOptions;
    if (creationOptions && creationOptions.shellPath) {
      var sName = path.basename(creationOptions.shellPath).toLowerCase();
      if (sName.includes('powershell') || sName.includes('pwsh')) return 'powershell';
      if (sName.includes('cmd')) return 'cmd';
      if (sName.includes('bash')) return 'bash';
      if (sName.includes('zsh')) return 'zsh';
      if (sName.includes('fish')) return 'fish';
      if (sName.includes('wsl')) return 'wsl';
      return sName.replace(/\.exe$/, '');
    }
  } catch (termShErr) {
    console.debug('[TERMINAL] Terminal creationOptions check skipped:', termShErr ? termShErr.message : termShErr);
  }
  return guessShellFromEnv();
}

export function getPlatformName() {
  var p = process.platform;
  if (p === 'win32') return 'windows';
  if (p === 'darwin') return 'macos';
  return 'linux';
}

export function getShellName(sessionId) {
  var sess = ss.getAllSessions()[sessionId];
  var term = sess ? sess.terminal : null;
  return detectShellName(term);
}

export function resolveShellExecutableArgs(shellName, command) {
  var shellExe = '';
  var shellArg = '';
  var lowerShell = String(shellName || '').toLowerCase();
  if (lowerShell.includes('powershell') || lowerShell.includes('pwsh')) {
    shellExe = process.env.PWSH_EXE || (process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
    shellArg = '-NoProfile -NonInteractive -Command';
  } else if (lowerShell.includes('cmd')) {
    shellExe = process.env.COMSPEC || 'cmd.exe';
    shellArg = '/c';
  } else if (lowerShell.includes('wsl')) {
    shellExe = 'wsl.exe';
    shellArg = '--';
  } else {
    shellExe = process.env.SHELL || 'bash';
    shellArg = '-c';
  }
  return {
    shellExe: shellExe,
    fullArgs: shellArg.split(' ').concat([command])
  };
}

function resolveOrCreateVscodeTerminal(sess, sessionId, workspace, isBackground) {
  var termKey = isBackground ? 'backgroundTerminal' : 'terminal';
  var cwdKey = isBackground ? 'backgroundCwd' : 'currentCwd';
  if (sess[termKey]) {
    return sess[termKey];
  }

  var termName = isBackground
    ? ((sessionId && sessionId !== 'default') ? ('CodeRun(BG) (' + sessionId + ')') : 'CodeRun(BG)')
    : ((sessionId && sessionId !== 'default') ? ('CodeRun(main) (' + sessionId + ')') : 'CodeRun(main)');
  var legacyName = isBackground
    ? ('CodeRun Background (' + (sessionId || 'default') + ')')
    : ('CodeRun (' + (sessionId || 'default') + ')');

  var allTerms = (vscode.window && vscode.window.terminals) ? vscode.window.terminals : [];
  for (var i = 0; i < allTerms.length; i++) {
    if (allTerms[i].name === termName || allTerms[i].name === legacyName) {
      sess[termKey] = allTerms[i];
      if (!sess[cwdKey] && workspace) {
        sess[cwdKey] = ps.getCanonicalWorkspace(workspace);
      }
      return sess[termKey];
    }
  }

  var cwd = workspace || undefined;
  if (!cwd && vscode.workspace && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    cwd = vscode.workspace.workspaceFolders[0].uri.fsPath;
  }
  sess[cwdKey] = cwd ? ps.getCanonicalWorkspace(cwd) : null;

  var termOptions = {
    name: termName,
    cwd: cwd,
    env: {
      GIT_PAGER: 'cat',
      PAGER: 'cat'
    }
  };
  if (vscode.TerminalLocation && vscode.TerminalLocation.Panel) {
    termOptions.location = vscode.TerminalLocation.Panel;
  }

  if (vscode.window && typeof vscode.window.createTerminal === 'function') {
    sess[termKey] = vscode.window.createTerminal(termOptions);
  } else {
    sess[termKey] = null;
    return null;
  }

  ss.ensureGlobalTerminalCloseListener();
  return sess[termKey];
}

export function getTerminal(sessionId, workspace) {
  return resolveOrCreateVscodeTerminal(ss.getSession(sessionId), sessionId, workspace, false);
}

export function getBackgroundTerminal(sessionId, workspace) {
  return resolveOrCreateVscodeTerminal(ss.getSession(sessionId), sessionId, workspace, true);
}

export function waitForShellIntegration(terminal, timeoutMs) {
  if (!terminal) return Promise.resolve(null);
  if (terminal.shellIntegration) {
    return Promise.resolve(terminal.shellIntegration);
  }
  timeoutMs = timeoutMs || 150;
  var disposable = null;

  function executor(resolve) {
    var timer = setTimeout(function onTimeout() {
      if (disposable) disposable.dispose();
      resolve(terminal.shellIntegration || null);
    }, timeoutMs);

    function onIntegrationChange(event) {
      if (event && event.terminal === terminal && event.shellIntegration) {
        clearTimeout(timer);
        if (disposable) disposable.dispose();
        resolve(event.shellIntegration);
      }
    }

    if (vscode.window && typeof vscode.window.onDidChangeTerminalShellIntegration === 'function') {
      disposable = vscode.window.onDidChangeTerminalShellIntegration(onIntegrationChange);
    } else {
      clearTimeout(timer);
      resolve(null);
    }
  }
  return new Promise(executor);
}

export function isSameDirectoryPath(p1, p2) {
  if (!p1 || !p2) return false;
  var n1 = path.resolve(String(p1)).replace(/\\/g, '/');
  var n2 = path.resolve(String(p2)).replace(/\\/g, '/');
  if (process.platform === 'win32') {
    return n1.toLowerCase() === n2.toLowerCase();
  }
  return n1 === n2;
}

export function getCdCommand(targetPath, shellName) {
  var sName = (shellName || '').toLowerCase();
  var resolved = path.resolve(String(targetPath));
  if (sName.includes('powershell') || sName.includes('pwsh')) {
    return "Set-Location -LiteralPath '" + resolved.replace(/'/g, "''") + "'";
  }
  if (sName.includes('cmd')) {
    return 'cd /d "' + resolved + '"';
  }
  return 'cd "' + resolved.replace(/"/g, '\\"') + '"';
}

function formatSandboxReplacement(match, prefix, sub) {
  var canonicalSandbox = ps.getCanonicalSandboxRoot();
  var fullPath = sub ? path.join(canonicalSandbox, sub.replace(/^[\\/]/, '')) : canonicalSandbox;
  if (prefix === '"' || prefix === "'") {
    return prefix + fullPath;
  }
  return prefix + '"' + fullPath + '"';
}

export function expandSandboxPathInCommand(cmd, canonicalSandbox) {
  if (!cmd || !canonicalSandbox) return cmd;
  var result = String(cmd);
  var regexTildeSandbox = /(^|[\s"'=])~[\\/]\.coderun[\\/]sandbox([\\/][^\s"'&;|]+)?/g;
  result = result.replace(regexTildeSandbox, formatSandboxReplacement);
  var regexRelSandbox = /(^|[\s"'=])\.coderun[\\/]sandbox([\\/][^\s"'&;|]+)?/g;
  result = result.replace(regexRelSandbox, formatSandboxReplacement);
  return result;
}

export function applyGitPagerSuppression(command, shellName) {
  if (!/^\s*git\s+/i.test(command) && !/\b(?:git\s+(?:diff|log|show|branch))\b/i.test(command)) {
    return command;
  }
  var lowerSh = String(shellName || '').toLowerCase();
  if (lowerSh.includes('powershell') || lowerSh.includes('pwsh')) {
    return '$env:GIT_PAGER = "cat"; $env:PAGER = "cat"; ' + command;
  }
  if (lowerSh.includes('cmd')) {
    return 'set GIT_PAGER=cat && set PAGER=cat && ' + command;
  }
  return 'GIT_PAGER=cat PAGER=cat ' + command;
}
