// sessionStore.js
// Manages per-session terminal handles, background task maps, CWD tracking, and VS Code listeners.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as pt from './processTerminal.js';
import * as path from 'node:path';
import { execFile } from 'node:child_process';

// ==========================================
// TERMINAL SESSION STATE & LISTENERS
// ==========================================

var sessions = {};
var terminalListeners = [];
var executionCounter = 0;
var executionExitStates = new WeakMap();
var registeredCloseListenerFn = null;
var registeredEndListenerFn = null;

function createSessionState(sessionId) {
  return {
    id: sessionId,
    terminal: null,
    backgroundTerminal: null,
    currentCwd: null,
    backgroundCwd: null,
    lastSessionOutput: '',
    lastBackgroundOutput: '',
    lastSessionActive: false,
    lastBackgroundActive: false,
    lastCheckedPosition: 0,
    lastBackgroundCheckedPosition: 0,
    activeExecId: null,
    activeBackgroundExecId: null,
    activeChildProcess: null,
    backgroundTasks: {},
    pendingInteractiveReader: null,
    pendingInteractiveExecution: null,
    sendEventCallback: null,
    lastMainExecution: null,
    lastBackgroundExecution: null
  };
}

export function nextExecutionId(prefix) {
  executionCounter++;
  return (prefix || 'term_') + executionCounter;
}

export function cancelLaunches(sess, background) {
  for (var launch of sess.launches || []) {
    if (background === undefined || launch.background === background) launch.cancelled = true;
  }
}

export async function awaitIntegration(sess, background, pending) {
  var launch = { background, cancelled: false };
  sess.launches ||= new Set();
  sess.launches.add(launch);
  try {
    launch.integration = await pending;
  } catch (error) {
    console.debug('[TERMINAL] Integration unavailable:', error.message);
  } finally {
    sess.launches.delete(launch);
  }
  return launch;
}

export function getAllSessions() {
  return sessions;
}

export function getSession(sessionId) {
  var sid = sessionId || 'default';
  if (!sessions[sid]) {
    sessions[sid] = createSessionState(sid);
  }
  return sessions[sid];
}

export function setSendEventCallback(callback, sessionId) {
  var sess = getSession(sessionId);
  sess.sendEventCallback = callback;
}

export function getCurrentCwd(sessionId) {
  var sess = getSession(sessionId);
  return sess.currentCwd || null;
}

export function setCurrentCwd(sessionId, newCwd) {
  var sess = getSession(sessionId);
  sess.currentCwd = newCwd ? path.resolve(String(newCwd)) : null;
}

export function getBackgroundTaskStatus(taskId, sessionId) {
  var sess = getSession(sessionId);
  return sess.backgroundTasks[taskId] || null;
}

export function killChildProcess(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      // A blocked Windows helper must not hold the extension process open indefinitely.
      execFile('taskkill', ['/F', '/T', '/PID', String(proc.pid)], { timeout: 5000, windowsHide: true }, onKillDone);
      function onKillDone(error) {
        if (!error || proc.exitCode != null || proc.signalCode != null) return;
        console.warn('[TERMINAL] Process tree cleanup failed', error.message);
        proc.kill('SIGTERM');
      }
    } else {
      proc.kill('SIGTERM');
    }
  } catch (killErr) {
    console.debug('[TERMINAL] Kill child process skipped:', killErr ? killErr.message : killErr);
  }
}

export function removeSession(sessionId) {
  if (!sessionId) return;
  var sess = sessions[sessionId];
  if (sess) {
    cancelLaunches(sess);
    pt.dispose(sess);
    if (sess.activeChildProcess) {
      killChildProcess(sess.activeChildProcess);
      sess.activeChildProcess = null;
    }
    for (var bgId in sess.backgroundTasks) {
      var bgTask = sess.backgroundTasks[bgId];
      if (bgTask && bgTask.childProcess) {
        killChildProcess(bgTask.childProcess);
        bgTask.childProcess = null;
      }
    }
    if (sess.terminal) {
      try {
        sess.terminal.dispose();
      } catch (dispErr) {
        console.debug('[TERMINAL] Dispose terminal skipped:', dispErr ? dispErr.message : dispErr);
      }
      sess.terminal = null;
    }
    if (sess.backgroundTerminal) {
      try {
        sess.backgroundTerminal.dispose();
      } catch (dispBgErr) {
        console.debug('[TERMINAL] Dispose background terminal skipped:', dispBgErr ? dispBgErr.message : dispBgErr);
      }
      sess.backgroundTerminal = null;
    }
  }
  delete sessions[sessionId];
}

export function recordShellExecutionEnd(execution, exitCode) {
  if (!execution || typeof execution !== 'object') return;
  var entry = executionExitStates.get(execution);
  if (entry) {
    entry.ended = true;
    entry.exitCode = typeof exitCode === 'number' ? exitCode : execution.exitCode;
    if (typeof entry.resolve === 'function') {
      var fn = entry.resolve;
      entry.resolve = null;
      fn(entry.exitCode);
    }
  } else {
    executionExitStates.set(execution, {
      ended: true,
      exitCode: typeof exitCode === 'number' ? exitCode : execution.exitCode,
      resolve: null
    });
  }
}

export function registerExecutionForExitCode(execution) {
  if (!execution || typeof execution !== 'object') return;
  if (!executionExitStates.has(execution)) {
    executionExitStates.set(execution, { ended: false, exitCode: undefined, resolve: null });
  }
}

export function resolveExecutionExitCode(execution) {
  if (!execution || typeof execution !== 'object') return Promise.resolve(null);
  if (typeof execution.exitCode === 'number') {
    return Promise.resolve(execution.exitCode);
  }
  var entry = executionExitStates.get(execution);
  if (entry && entry.ended) {
    return Promise.resolve(typeof entry.exitCode === 'number' ? entry.exitCode : null);
  }
  function waitForExitExecutor(resolve) {
    var timer = setTimeout(function onExitWaitTimeout() {
      var cur = executionExitStates.get(execution);
      if (cur && cur.resolve === finishExitWait) {
        cur.resolve = null;
      }
      resolve(typeof execution.exitCode === 'number' ? execution.exitCode : null);
    }, 300);

    function finishExitWait(code) {
      clearTimeout(timer);
      if (typeof code === 'number') {
        resolve(code);
      } else {
        resolve(typeof execution.exitCode === 'number' ? execution.exitCode : null);
      }
    }

    var state = executionExitStates.get(execution);
    if (!state) {
      state = { ended: false, exitCode: undefined, resolve: finishExitWait };
      executionExitStates.set(execution, state);
    } else {
      state.resolve = finishExitWait;
    }
  }
  return new Promise(waitForExitExecutor);
}

export function onTerminalClosed(terminal) {
  if (!terminal) return;
  for (var sid in sessions) {
    var sess = sessions[sid];
    if (sess && sess.terminal === terminal) {
      cancelLaunches(sess, false);
      console.log('[TERMINAL] Main terminal closed for session:', sid);
      sess.terminal = null;
      sess.currentCwd = null;
      if (sess.activeChildProcess) continue;
      sess.lastSessionActive = false;
      sess.activeExecId = null;
      sess.pendingInteractiveReader = null;
      sess.pendingInteractiveExecution = null;
    }
    if (sess && sess.backgroundTerminal === terminal) {
      cancelLaunches(sess, true);
      console.log('[TERMINAL] Background terminal closed for session:', sid);
      sess.backgroundTerminal = null;
      sess.backgroundCwd = null;
      if (sess.backgroundTasks[sess.activeBackgroundExecId]?.childProcess) continue;
      sess.lastBackgroundActive = false;
      sess.activeBackgroundExecId = null;
    }
  }
}

export function ensureGlobalTerminalCloseListener() {
  if (vscode.window && vscode.window.onDidCloseTerminal && registeredCloseListenerFn !== vscode.window.onDidCloseTerminal) {
    registeredCloseListenerFn = vscode.window.onDidCloseTerminal;
    function onCloseTerm(term) {
      onTerminalClosed(term);
    }
    var sub = vscode.window.onDidCloseTerminal(onCloseTerm);
    terminalListeners.push(sub);
  }
}

export function ensureGlobalShellEndListener() {
  if (vscode.window && vscode.window.onDidEndTerminalShellExecution && registeredEndListenerFn !== vscode.window.onDidEndTerminalShellExecution) {
    registeredEndListenerFn = vscode.window.onDidEndTerminalShellExecution;
    function onShellExecEnd(e) {
      if (e && e.execution) {
        recordShellExecutionEnd(e.execution, e.exitCode);
      }
    }
    var sub = vscode.window.onDidEndTerminalShellExecution(onShellExecEnd);
    terminalListeners.push(sub);
  }
}

export function registerTerminalListeners(context) {
  if (!vscode.window) return;
  if (vscode.window.onDidStartTerminalShellExecution) {
    try {
      function onShellStart(e) {
        if (e && e.terminal) {
          console.log('[TERMINAL] Shell execution started for terminal:', e.terminal.name);
        }
      }
      var startListener = vscode.window.onDidStartTerminalShellExecution(onShellStart);
      terminalListeners.push(startListener);
      if (context && context.subscriptions) {
        context.subscriptions.push(startListener);
      }
    } catch (startErr) {
      console.debug('[TERMINAL] Failed to register shell start listener:', startErr ? startErr.message : startErr);
    }
  }

  if (vscode.window.onDidEndTerminalShellExecution) {
    try {
      if (registeredEndListenerFn !== vscode.window.onDidEndTerminalShellExecution) {
        registeredEndListenerFn = vscode.window.onDidEndTerminalShellExecution;
        function onShellEnd(e) {
          if (e && e.execution) {
            recordShellExecutionEnd(e.execution, e.exitCode);
          }
          if (e && e.terminal) {
            console.log('[TERMINAL] Shell execution ended for terminal:', e.terminal.name);
          }
        }
        var endListener = vscode.window.onDidEndTerminalShellExecution(onShellEnd);
        terminalListeners.push(endListener);
        if (context && context.subscriptions) {
          context.subscriptions.push(endListener);
        }
      }
    } catch (endErr) {
      console.debug('[TERMINAL] Failed to register shell end listener:', endErr ? endErr.message : endErr);
    }
  }

  if (vscode.window.onDidCloseTerminal) {
    try {
      if (registeredCloseListenerFn !== vscode.window.onDidCloseTerminal) {
        registeredCloseListenerFn = vscode.window.onDidCloseTerminal;
        function onTermClose(term) {
          onTerminalClosed(term);
        }
        var closeListener = vscode.window.onDidCloseTerminal(onTermClose);
        terminalListeners.push(closeListener);
        if (context && context.subscriptions) {
          context.subscriptions.push(closeListener);
        }
      }
    } catch (closeErr) {
      console.debug('[TERMINAL] Failed to register terminal close listener:', closeErr ? closeErr.message : closeErr);
    }
  }
}

export function disposeSession(sessionId) {
  removeSession(sessionId);
}

export function dispose() {
  for (var i = 0; i < terminalListeners.length; i++) {
    try {
      terminalListeners[i].dispose();
    } catch (dispLsnrErr) {
      console.debug('[TERMINAL] Dispose listener error:', dispLsnrErr ? dispLsnrErr.message : dispLsnrErr);
    }
  }
  terminalListeners = [];
  registeredCloseListenerFn = null;
  registeredEndListenerFn = null;
  for (var sid in sessions) {
    removeSession(sid);
  }
  sessions = {};
  executionCounter = 0;
}
