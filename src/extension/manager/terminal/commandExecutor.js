// commandExecutor.js
// Orchestrates command validation, CWD security checks, interactivity decisions, and execution delegation.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as ps from '../../tools/pathSecurity.js';
import * as ss from './sessionStore.js';
import * as sd from './shellDetector.js';
import * as id from './interactiveDetector.js';
import * as br from './backgroundRunner.js';
import * as fr from './foregroundRunner.js';

// ==========================================
// MAIN TERMINAL COMMAND ORCHESTRATOR
// ==========================================

export async function executeCommand(command, timeout, background, isInteractive, sessionId, workspace, requestedCwd) {
  timeout = timeout || 30;
  var sess = ss.getSession(sessionId);

  var effectiveInteractive = false;
  if (typeof isInteractive === 'boolean') {
    effectiveInteractive = isInteractive;
    if (!effectiveInteractive && id.isBlockingTtyCommand(command)) {
      effectiveInteractive = true;
    }
  } else {
    effectiveInteractive = id.checkInteractiveCommand(command);
  }

  var effectiveBackground = false;
  if (typeof background === 'boolean') {
    effectiveBackground = background;
  }

  var terminal = null;
  var bgTerminal = null;
  if (effectiveBackground) {
    bgTerminal = sd.getBackgroundTerminal(sessionId, workspace);
    if (bgTerminal && typeof bgTerminal.show === 'function') {
      bgTerminal.show(true);
    }
  } else {
    terminal = sd.getTerminal(sessionId, workspace);
    if (terminal && typeof terminal.show === 'function') {
      terminal.show(true);
    }
  }

  var canonicalWs = workspace ? ps.getCanonicalWorkspace(workspace) : '';
  if (!canonicalWs && vscode.workspace && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    canonicalWs = ps.getCanonicalWorkspace(vscode.workspace.workspaceFolders[0].uri.fsPath);
  }
  var canonicalSandbox = ps.getCanonicalSandboxRoot();

  if (effectiveBackground) {
    if (!sess.backgroundCwd) sess.backgroundCwd = canonicalWs || (workspace || undefined);
  } else {
    if (!sess.currentCwd) sess.currentCwd = canonicalWs || (workspace || undefined);
  }

  var targetCwd = null;
  if (requestedCwd) {
    var check = ps.resolveSafePath(requestedCwd, canonicalWs);
    if (!check.safe || !check.canonicalPath) {
      return {
        command: command,
        stdout: '',
        stderr: 'Security error: requested working directory is outside workspace and sandbox: ' + requestedCwd,
        exitCode: 1,
        durationMs: 0,
        success: false,
        status: 'failed',
        workingDirectory: canonicalWs || workspace || ''
      };
    }
    targetCwd = check.canonicalPath;
  }

  var trimmedCmd = (command || '').trim();
  if (!targetCwd) {
    var hasSandboxRef = /(?:~[\\/]\.coderun[\\/]sandbox|\.coderun[\\/]sandbox|[a-zA-Z]:[\\/][^'"]*?\.coderun[\\/]sandbox)/i.test(trimmedCmd);
    targetCwd = hasSandboxRef ? canonicalSandbox : canonicalWs;
  }

  var activeTermForShell = effectiveBackground ? (bgTerminal || terminal) : terminal;
  var shellName = sd.detectShellName(activeTermForShell);
  var platformName = sd.getPlatformName();

  command = sd.expandSandboxPathInCommand(command, canonicalSandbox);
  command = sd.applyGitPagerSuppression(command, shellName);

  var currentTermCwd = effectiveBackground ? sess.backgroundCwd : sess.currentCwd;
  var isSameCwd = Boolean(targetCwd && currentTermCwd && sd.isSameDirectoryPath(targetCwd, currentTermCwd));
  var isCdOnly = /^\s*(?:cd|Set-Location|chdir)\s+[^;&|\r\n]+$/i.test(trimmedCmd) && !/[;&|\r\n]/.test(trimmedCmd) && !/&&|\|\|/.test(trimmedCmd);

  if (targetCwd && !isSameCwd) {
    var cdCmd = sd.getCdCommand(targetCwd, shellName);
    if (isCdOnly) {
      command = cdCmd;
    } else {
      var lowerSh = shellName.toLowerCase();
      command = (lowerSh.includes('powershell') || lowerSh.includes('pwsh'))
        ? (cdCmd + '; ' + command)
        : (cdCmd + ' && ' + command);
    }
    if (effectiveBackground) {
      sess.backgroundCwd = targetCwd;
    } else {
      sess.currentCwd = targetCwd;
    }
  } else if (isCdOnly && targetCwd) {
    command = sd.getCdCommand(targetCwd, shellName);
  }

  var cwd = targetCwd || (effectiveBackground ? sess.backgroundCwd : sess.currentCwd) || workspace || undefined;
  var startedAt = Date.now();
  var sendEvent = sess.sendEventCallback;

  if (effectiveBackground) {
    return br.runBackgroundExecution({
      sess: sess,
      command: command,
      bgTerminal: bgTerminal,
      shellName: shellName,
      platformName: platformName,
      cwd: cwd,
      sessionId: sessionId,
      startedAt: startedAt,
      sendEvent: sendEvent
    });
  }

  var shellIntegration = terminal ? terminal.shellIntegration : null;
  if (!shellIntegration && terminal && typeof vscode.window.onDidChangeTerminalShellIntegration === 'function') {
    var launch = await ss.awaitIntegration(sess, false, sd.waitForShellIntegration(terminal, 1500));
    if (launch.cancelled) return { command, success: false, stopped: true, status: 'stopped', exitCode: 130 };
    shellIntegration = launch.integration;
  }

  if (shellIntegration) {
    var siOutcome = await fr.runShellIntegrationCommand({
      sess: sess,
      shellIntegration: shellIntegration,
      command: command,
      timeout: timeout,
      effectiveInteractive: effectiveInteractive,
      shellName: shellName,
      platformName: platformName,
      cwd: cwd,
      startedAt: startedAt,
      sendEvent: sendEvent
    });
    if (siOutcome) {
      return siOutcome;
    }
  }

  if (effectiveInteractive && !id.isBatchCommand(command)) {
    return fr.runInteractiveTerminalFallback({
      sess: sess,
      terminal: terminal,
      targetCwd: targetCwd,
      isSameCwd: isSameCwd,
      shellName: shellName,
      platformName: platformName,
      command: command,
      cwd: cwd,
      startedAt: startedAt,
      sendEvent: sendEvent
    });
  }

  return fr.runChildProcessFallback({
    sess: sess,
    command: command,
    timeout: timeout,
    shellName: shellName,
    platformName: platformName,
    cwd: cwd,
    startedAt: startedAt,
    sendEvent: sendEvent
  });
}
