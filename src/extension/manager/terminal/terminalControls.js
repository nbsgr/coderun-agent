// terminalControls.js
// Provides interactive terminal input, live output polling, state inspection, stop, and reset controls.
// Pure functions, traditional function declarations only.

import * as ss from './sessionStore.js';
import * as pt from './processTerminal.js';
import * as sd from './shellDetector.js';
import * as id from './interactiveDetector.js';

// ==========================================
// INPUT, POLLING, STATE & STOP CONTROLS
// ==========================================

export async function sendTerminalInput(text, sessionId, addNewLine, useBackground) {
  var sess = ss.getSession(sessionId);
  var mainActive = Boolean(sess.lastSessionActive || sess.activeExecId || sess.pendingInteractiveExecution);
  var hasRunningBg = false;
  for (var bId in sess.backgroundTasks) {
    var bTask = sess.backgroundTasks[bId];
    if (bTask && bTask.status === 'running' && bTask.terminal) {
      hasRunningBg = true;
      break;
    }
  }
  var bgActive = Boolean(sess.lastBackgroundActive || sess.activeBackgroundExecId || hasRunningBg);
  var targetBg = (typeof useBackground === 'boolean') ? useBackground : (!mainActive && bgActive);
  var targetLabel = targetBg ? 'CodeRun(BG)' : 'CodeRun(main)';

  if (targetBg && !bgActive) {
    return {
      success: false,
      status: 'not_running',
      stdout: '',
      output: '',
      interactive: false,
      message: 'No active background command is running in ' + targetLabel + '.'
    };
  }

  var prevMainStatus = sess.lastMainExecution ? sess.lastMainExecution.status : '';
  if (!targetBg && !mainActive && (prevMainStatus === 'timed_out' || prevMainStatus === 'stopped' || prevMainStatus === 'cancelled' || prevMainStatus === 'failed')) {
    return {
      success: false,
      status: 'not_running',
      stdout: '',
      output: '',
      interactive: false,
      message: 'Previous command already ended (' + prevMainStatus + '); refusing to type into an idle shell prompt. Re-run the interactive command with run_terminal.'
    };
  }

  var child = targetBg ? sess.backgroundTasks[sess.activeBackgroundExecId]?.childProcess : sess.activeChildProcess;
  if (child) {
    return { success: false, status: 'unavailable', stdout: '', output: '', interactive: false,
      message: 'This command runs in a separate process. Use an interactive terminal for input.' };
  }
  var term = targetBg ? sd.getBackgroundTerminal(sessionId) : sd.getTerminal(sessionId);
  if (!term) {
    return {
      success: false,
      status: 'not_running',
      stdout: '',
      output: '',
      interactive: false,
      message: 'Terminal handle unavailable for ' + targetLabel + '.'
    };
  }
  term.show(true);

  var rawText = String(text != null ? text : '');
  // Strip only trailing CR/LF (preserve interior backslashes such as Windows paths like C:\new\temp)
  var cleanText = rawText.replace(/(?:\\r\\n|\\n|\\r|[\r\n])+$/, '');
  var shouldAddNewline = addNewLine !== false;
  if (cleanText.length < rawText.length) {
    shouldAddNewline = true;
  }

  term.sendText(cleanText, shouldAddNewline);

  var pollStart = Date.now();
  var outKey = targetBg ? 'lastBackgroundOutput' : 'lastSessionOutput';
  var posKey = targetBg ? 'lastBackgroundCheckedPosition' : 'lastCheckedPosition';
  while (Date.now() - pollStart < 1200) {
    await new Promise(function waitPollTick(resolve) { setTimeout(resolve, 150); });
    var curLen = (sess[outKey] || '').length;
    var stillActive = targetBg ? Boolean(sess.activeBackgroundExecId) : Boolean(sess.activeExecId || sess.lastSessionActive);
    if (!stillActive && curLen > (sess[posKey] || 0)) {
      break;
    }
    if (curLen > (sess[posKey] || 0) && (Date.now() - pollStart) >= 450) {
      break;
    }
  }

  var fullOutput = sess[outKey] || '';
  var responseOutput = fullOutput.substring(sess[posKey] || 0);
  sess[posKey] = fullOutput.length;

  var isExitCommand = /^\s*(\.exit|exit\(\)|quit\(\)|exit|quit)\s*$/i.test(cleanText);
  if (isExitCommand && !targetBg) {
    sess.lastSessionActive = false;
    sess.activeExecId = null;
    sess.pendingInteractiveExecution = null;
  }

  if (!targetBg && sess.lastMainExecution) {
    sess.lastMainExecution.lastInput = cleanText;
    if (responseOutput && sess.lastMainExecution.stdout.indexOf(responseOutput) === -1) {
      sess.lastMainExecution.stdout = (sess.lastMainExecution.stdout ? (sess.lastMainExecution.stdout + '\n') : '') + responseOutput;
    }
    if (isExitCommand) {
      sess.lastMainExecution.status = 'completed';
      sess.lastMainExecution.exitCode = 0;
      sess.lastMainExecution.success = true;
      sess.lastMainExecution.endedAt = Date.now();
    }
  }

  var stillRunning = targetBg ? Boolean(sess.activeBackgroundExecId) : Boolean(sess.activeExecId || sess.lastSessionActive);
  var promptCheck = id.detectPrompt(responseOutput);

  return {
    success: true,
    status: !stillRunning ? 'completed' : (promptCheck.interactive ? 'waiting_for_input' : 'waiting_for_input'),
    stdout: responseOutput,
    output: responseOutput,
    interactive: stillRunning && !isExitCommand,
    waitingForInput: Boolean(stillRunning && promptCheck.interactive),
    message: 'Input sent to ' + targetLabel + ': ' + (cleanText || '(empty/newline)') + (responseOutput ? ('\nResponse output:\n' + responseOutput) : '')
  };
}

export async function checkTerminalOutput(sessionId) {
  var sess = ss.getSession(sessionId);

  function waitTick(resolve) {
    setTimeout(resolve, 250);
  }
  await new Promise(waitTick);

  var fullOutput = sess.lastSessionOutput || '';
  var shellName = sess.terminal ? sd.detectShellName(sess.terminal) : 'unknown';
  var platformName = sd.getPlatformName();

  var newOutput = fullOutput.substring(sess.lastCheckedPosition);
  sess.lastCheckedPosition = fullOutput.length;

  var isWaiting = sess.lastSessionActive;
  var hasRunningBackground = false;
  for (var bKey in sess.backgroundTasks) {
    if (sess.backgroundTasks[bKey] && sess.backgroundTasks[bKey].status === 'running') {
      hasRunningBackground = true;
      break;
    }
  }
  var hasActiveExecution = !!sess.activeExecId || !!sess.activeChildProcess || hasRunningBackground;
  var promptCheck = id.detectPrompt(newOutput);
  var currentStatus = (isWaiting || promptCheck.interactive) ? 'waiting_for_input' : (hasActiveExecution ? 'active' : 'completed');
  return {
    shell: shellName,
    platform: platformName,
    stdout: newOutput,
    stderr: '',
    exitCode: null,
    durationMs: 0,
    success: true,
    status: currentStatus,
    waitingForInput: isWaiting || promptCheck.interactive,
    interactive: isWaiting || promptCheck.interactive,
    promptDetected: promptCheck.promptDetected
  };
}

function buildBackgroundTerminalState(sess, sessionId) {
  var bgTerm = sess.backgroundTerminal;
  var bgTermName = bgTerm ? bgTerm.name : ((sessionId && sessionId !== 'default') ? ('CodeRun(BG) (' + sessionId + ')') : 'CodeRun(BG)');
  var shellNameBg = bgTerm ? sd.detectShellName(bgTerm) : sd.getShellName(sessionId);
  var platformNameBg = sd.getPlatformName();
  var lastBgExec = sess.lastBackgroundExecution;

  var runningBgTask = null;
  for (var bId in sess.backgroundTasks) {
    var task = sess.backgroundTasks[bId];
    if (task && (task.status === 'running' || task.status === 'submitted_to_terminal')) {
      runningBgTask = task;
      break;
    }
  }

  if (runningBgTask) {
    if (runningBgTask.terminalName) bgTermName = runningBgTask.terminalName;
    if (runningBgTask.id !== lastBgExec?.taskId) lastBgExec = runningBgTask;
  }
  var bgStatus = runningBgTask ? 'running' : (lastBgExec ? lastBgExec.status : 'idle');
  var bgExitCode = runningBgTask ? null : (lastBgExec ? lastBgExec.exitCode : null);
  var bgExitCodeZero = bgExitCode === 0;
  var bgStdout = runningBgTask?.stdout ?? lastBgExec?.stdout ?? sess.lastBackgroundOutput ?? '';
  var bgStderr = (lastBgExec && lastBgExec.stderr) || '';
  var bgCommand = (lastBgExec && lastBgExec.command) || (runningBgTask && runningBgTask.command) || '';
  var bgCwd = runningBgTask?.cwd || lastBgExec?.cwd || sess.backgroundCwd || '';

  var crossReferencedFromMain = false;
  if (!bgCommand && !lastBgExec && !runningBgTask && (sess.lastMainExecution || sess.lastSessionOutput)) {
    var lastMain = sess.lastMainExecution;
    var mainCmd = (lastMain && lastMain.command) || '';
    bgCommand = mainCmd ? (mainCmd + ' (ran in Main Terminal)') : '';
    bgStdout = (lastMain && lastMain.stdout) || sess.lastSessionOutput || '';
    bgStderr = (lastMain && lastMain.stderr) || '';
    bgExitCode = lastMain ? lastMain.exitCode : null;
    bgExitCodeZero = bgExitCode === 0;
    bgStatus = 'idle';
    bgCwd = (lastMain && lastMain.cwd) || sess.currentCwd || bgCwd;
    crossReferencedFromMain = true;
  }

  var bgMessage = '';
  if (!bgCommand && !lastBgExec && !runningBgTask) {
    bgMessage = 'Background terminal (' + bgTermName + ') is idle. No commands have been executed yet in this session.';
  } else if (runningBgTask) {
    bgMessage = 'Background terminal has an active running task (' + runningBgTask.id + '): `' + bgCommand + '`.' +
      (runningBgTask.url ? (' Listening on ' + runningBgTask.url + '.') : '');
  } else if (crossReferencedFromMain) {
    bgMessage = 'Background terminal (' + bgTermName + ') is idle (no background commands executed).\n' +
      'Note: Recent command ran in Main Terminal (' + (sess.terminal ? sess.terminal.name : 'CodeRun(main)') + '): `' + bgCommand + '`. Status: ' + (sess.lastMainExecution ? sess.lastMainExecution.status : 'completed') +
      (bgExitCode != null ? (' (exit code: ' + bgExitCode + ', exited with zero: ' + bgExitCodeZero + ')') : '') +
      (bgStdout ? ('\nOutput:\n' + bgStdout.substring(Math.max(0, bgStdout.length - 1000))) : '');
  } else {
    bgMessage = 'Background terminal last command: `' + bgCommand + '`. Status: ' + bgStatus +
      (bgExitCode != null ? (' (exit code: ' + bgExitCode + ', exited with zero: ' + bgExitCodeZero + ')') : ' (running)') +
      (bgStdout ? ('\nOutput:\n' + bgStdout.substring(Math.max(0, bgStdout.length - 1000))) : '');
  }

  return {
    terminal: 'background',
    taskId: runningBgTask?.id || lastBgExec?.taskId,
    terminalName: bgTermName,
    has_executed_command: !!((lastBgExec && lastBgExec.command) || (runningBgTask && runningBgTask.command)),
    cross_referenced: crossReferencedFromMain,
    command: bgCommand,
    stdout: bgStdout,
    stderr: bgStderr,
    output: bgStdout,
    exit_code: bgExitCode,
    exit_code_zero: bgExitCodeZero,
    status: bgStatus,
    waiting_for_input: false,
    duration_ms: (lastBgExec && lastBgExec.durationMs) || (crossReferencedFromMain && sess.lastMainExecution ? sess.lastMainExecution.durationMs : 0),
    working_directory: bgCwd,
    cwd: bgCwd,
    shell: shellNameBg,
    platform: platformNameBg,
    url: (runningBgTask && runningBgTask.url) || (lastBgExec && lastBgExec.url) || null,
    message: bgMessage
  };
}

function buildMainTerminalState(sess, sessionId) {
  var mainTerm = sess.terminal;
  var mainTermName = mainTerm ? mainTerm.name : ((sessionId && sessionId !== 'default') ? ('CodeRun(main) (' + sessionId + ')') : 'CodeRun(main)');
  var shellNameMain = mainTerm ? sd.detectShellName(mainTerm) : sd.getShellName(sessionId);
  var platformNameMain = sd.getPlatformName();
  var lastMainExec = sess.lastMainExecution;

  var mainOutput = sess.lastSessionOutput || (lastMainExec ? lastMainExec.stdout : '');
  var mainStderr = (lastMainExec && lastMainExec.stderr) || '';
  var mainCommand = (lastMainExec && lastMainExec.command) || '';
  var mainCwd = sess.currentCwd || (lastMainExec && lastMainExec.cwd) || '';

  var isWaiting = sess.lastSessionActive;
  var hasActiveExecution = !!sess.activeExecId || !!sess.activeChildProcess;
  var promptCheck = id.detectPrompt(mainOutput);
  var isWaitingForInput = isWaiting || promptCheck.interactive || (lastMainExec && lastMainExec.waitingForInput);

  var mainStatus = isWaitingForInput ? 'waiting_for_input' : (hasActiveExecution ? 'active' : (lastMainExec ? lastMainExec.status : 'idle'));
  var mainExitCode = (hasActiveExecution || isWaitingForInput) ? null : (lastMainExec ? lastMainExec.exitCode : null);
  var mainExitCodeZero = mainExitCode === 0;

  var crossReferencedFromBg = false;
  if (!mainCommand && !lastMainExec && !hasActiveExecution && (sess.lastBackgroundExecution || sess.lastBackgroundOutput)) {
    var lastBg = sess.lastBackgroundExecution;
    var bgCmd = (lastBg && lastBg.command) || '';
    mainCommand = bgCmd ? (bgCmd + ' (ran in Background Terminal)') : '';
    mainOutput = (lastBg && lastBg.stdout) || sess.lastBackgroundOutput || '';
    mainStderr = (lastBg && lastBg.stderr) || '';
    mainExitCode = lastBg ? lastBg.exitCode : null;
    mainExitCodeZero = mainExitCode === 0;
    mainStatus = 'idle';
    mainCwd = (lastBg && lastBg.cwd) || sess.backgroundCwd || mainCwd;
    crossReferencedFromBg = true;
  }

  var mainMessage = '';
  if (!mainCommand && !lastMainExec && !hasActiveExecution) {
    mainMessage = 'Main terminal (' + mainTermName + ') is idle. No commands have been executed yet in this session.';
  } else if (isWaitingForInput) {
    mainMessage = 'Main terminal is waiting for user/prompt input for command: `' + mainCommand + '`.' +
      '\nUse `terminal_input` with text to respond, or `stop_terminal` to cancel.' +
      (mainOutput ? ('\nLatest terminal output:\n' + mainOutput.substring(Math.max(0, mainOutput.length - 1000))) : '');
  } else if (hasActiveExecution) {
    mainMessage = 'Main terminal is actively executing command: `' + mainCommand + '`.' +
      (mainOutput ? ('\nLatest terminal output:\n' + mainOutput.substring(Math.max(0, mainOutput.length - 1000))) : '');
  } else if (crossReferencedFromBg) {
    mainMessage = 'Main terminal (' + mainTermName + ') is idle (no main commands executed).\n' +
      'Note: Recent command ran in Background Terminal (' + (sess.backgroundTerminal ? sess.backgroundTerminal.name : 'CodeRun(BG)') + '): `' + mainCommand + '`. Status: ' + (sess.lastBackgroundExecution ? sess.lastBackgroundExecution.status : 'completed') +
      (mainExitCode != null ? (' (exit code: ' + mainExitCode + ', exited with zero: ' + mainExitCodeZero + ')') : '') +
      (mainOutput ? ('\nOutput:\n' + mainOutput.substring(Math.max(0, mainOutput.length - 1000))) : '');
  } else {
    mainMessage = 'Main terminal last command: `' + mainCommand + '`. Status: ' + mainStatus +
      (mainExitCode != null ? (' (exit code: ' + mainExitCode + ', exited with zero: ' + mainExitCodeZero + ')') : '') +
      (mainOutput ? ('\nOutput:\n' + mainOutput.substring(Math.max(0, mainOutput.length - 1000))) : '');
  }

  return {
    terminal: 'main',
    terminalName: mainTermName,
    has_executed_command: !!((lastMainExec && lastMainExec.command) || (sess.activeExecId && mainCommand)),
    cross_referenced: crossReferencedFromBg,
    command: mainCommand,
    stdout: mainOutput,
    stderr: mainStderr,
    output: mainOutput,
    exit_code: mainExitCode,
    exit_code_zero: mainExitCodeZero,
    status: mainStatus,
    waiting_for_input: isWaitingForInput,
    duration_ms: (lastMainExec && lastMainExec.durationMs) || (crossReferencedFromBg && sess.lastBackgroundExecution ? sess.lastBackgroundExecution.durationMs : 0),
    working_directory: mainCwd,
    cwd: mainCwd,
    shell: shellNameMain,
    platform: platformNameMain,
    message: mainMessage
  };
}

export async function getTerminalState(sessionId, options) {
  var sess = ss.getSession(sessionId);
  var isBackground = Boolean(options && (options.background === true || options.terminal === 'background' || options.terminal === 'bg'));
  function waitTick(resolve) {
    setTimeout(resolve, 200);
  }
  await new Promise(waitTick);
  return isBackground ? buildBackgroundTerminalState(sess, sessionId) : buildMainTerminalState(sess, sessionId);
}

// Notify listeners and history updater when a terminal task stops cleanly
function emitStopTerminalExit(sess, exitPayload) {
  if (!sess || !exitPayload) return;
  if (typeof sess.onTerminalExitCallback === 'function') {
    try {
      sess.onTerminalExitCallback(exitPayload);
    } catch (cbErr) {
      console.debug('[TERMINAL] Stop exit history callback skipped:', cbErr ? cbErr.message : cbErr);
    }
  }
  if (typeof sess.sendEventCallback === 'function') {
    sess.sendEventCallback(exitPayload);
  }
}

export async function stopTerminal(sessionId, target) {
  var sess = ss.getSession(sessionId);
  var normTarget = String(target || 'foreground').toLowerCase();
  var stopMain = normTarget === 'all' || normTarget === 'foreground' || normTarget === 'main' || normTarget === 'direct';
  var stopBg = normTarget === 'all' || normTarget === 'background' || normTarget === 'bg';
  var hadMainProcess = false;
  var hadBgProcess = false;
  if (stopMain) ss.cancelLaunches(sess, false);
  if (stopBg) ss.cancelLaunches(sess, true);
  for (var launch of sess.launches || []) {
    if (launch.background && stopBg) hadBgProcess = true;
    if (!launch.background && stopMain) hadMainProcess = true;
  }
  var prevMainExecId = sess.activeExecId || '';
  var prevBgExecId = sess.activeBackgroundExecId || '';
  var mainChild = !!sess.activeChildProcess;
  var backgroundChild = !!sess.backgroundTasks[prevBgExecId]?.childProcess;

  if (stopMain && sess.activeChildProcess) {
    console.log('[TERMINAL] Stopping active child process for session', sess.id);
    ss.killChildProcess(sess.activeChildProcess);
    sess.activeChildProcess = null;
    hadMainProcess = true;
  }

  if (stopBg) {
    for (var bgId in sess.backgroundTasks) {
      var bgTask = sess.backgroundTasks[bgId];
      if (bgTask && bgTask.status === 'running') {
        if (bgTask.childProcess) {
          ss.killChildProcess(bgTask.childProcess);
          bgTask.childProcess = null;
        }
        bgTask.status = 'cancelled';
        bgTask.endedAt = Date.now();
        hadBgProcess = true;
        if (!bgTask.exitEventSent) {
          bgTask.exitEventSent = true;
          emitStopTerminalExit(sess, {
            type: 'terminal_exit',
            terminalId: bgId,
            taskId: bgId,
            exitCode: 130,
            stopped: true,
            cancelled: true,
            background: true,
            command: bgTask.command || ''
          });
        }
      }
    }
    if (sess.lastBackgroundExecution && (sess.lastBackgroundExecution.status === 'running' || sess.lastBackgroundExecution.status === 'active')) {
      sess.lastBackgroundExecution.status = 'stopped';
      sess.lastBackgroundExecution.exitCode = 130;
      sess.lastBackgroundExecution.success = false;
      sess.lastBackgroundExecution.endedAt = Date.now();
    }
  }

  if (stopBg && (sess.backgroundTerminal || backgroundChild) && (sess.lastBackgroundActive || sess.activeBackgroundExecId || hadBgProcess)) {
    try {
      if (!backgroundChild && sess.backgroundTasks[prevBgExecId]?.terminal) sess.backgroundTerminal.sendText('\u0003', false);
    } catch (catchErr) {
      console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
    sess.lastBackgroundActive = false;
    sess.activeBackgroundExecId = null;
    hadBgProcess = true;
    if (prevBgExecId && (!sess.backgroundTasks[prevBgExecId] || !sess.backgroundTasks[prevBgExecId].exitEventSent)) {
      if (sess.backgroundTasks[prevBgExecId]) sess.backgroundTasks[prevBgExecId].exitEventSent = true;
      emitStopTerminalExit(sess, {
        type: 'terminal_exit',
        terminalId: prevBgExecId,
        taskId: prevBgExecId,
        exitCode: 130,
        stopped: true,
        cancelled: true,
        background: true
      });
    }
  }

  if (stopMain && (sess.terminal || mainChild) && (sess.lastSessionActive || sess.activeExecId || hadMainProcess)) {
    hadMainProcess = true;
    try {
      if (!mainChild && (sess.lastSessionActive || prevMainExecId)) {
        sess.terminal.show(true);
        sess.terminal.sendText('\u0003', false);
      }
    } catch (catchErr) {
      console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }

    if (sess.sendEventCallback) {
      sess.sendEventCallback({
        type: 'terminal_output',
        terminalId: prevMainExecId || ('term_stop_' + Date.now()),
        chunk: '^C\n'
      });
    }
    emitStopTerminalExit(sess, {
      type: 'terminal_exit',
      terminalId: prevMainExecId || '',
      taskId: prevMainExecId || '',
      exitCode: 130,
      stopped: true,
      cancelled: true,
      background: false
    });

    sess.lastSessionActive = false;
    sess.activeExecId = null;
    sess.pendingInteractiveReader = null;
    sess.pendingInteractiveExecution = null;
    sess.lastCheckedPosition = (sess.lastSessionOutput || '').length;

    if (sess.lastMainExecution && (sess.lastMainExecution.status === 'running' || sess.lastMainExecution.status === 'active' || sess.lastMainExecution.status === 'waiting_for_input')) {
      sess.lastMainExecution.status = 'stopped';
      sess.lastMainExecution.exitCode = 130;
      sess.lastMainExecution.success = false;
      sess.lastMainExecution.endedAt = Date.now();
    }

    return {
      success: true,
      status: 'stopped',
      target: normTarget,
      message: 'Sent Ctrl+C to stop running process in CodeRun(main) terminal.'
    };
  }

  if (hadMainProcess || hadBgProcess) {
    if (stopMain) {
      sess.lastSessionActive = false;
      sess.activeExecId = null;
      if (sess.lastMainExecution && (sess.lastMainExecution.status === 'running' || sess.lastMainExecution.status === 'active' || sess.lastMainExecution.status === 'waiting_for_input')) {
        sess.lastMainExecution.status = 'stopped';
        sess.lastMainExecution.exitCode = 130;
        sess.lastMainExecution.success = false;
        sess.lastMainExecution.endedAt = Date.now();
      }
    }
    return {
      success: true,
      status: 'stopped',
      target: normTarget,
      message: stopBg && !stopMain
        ? 'Stopped background process in CodeRun(BG) terminal.'
        : 'Stopped running terminal process.'
    };
  }

  return {
    success: false,
    status: 'not_running',
    target: normTarget,
    message: 'No active command or process was running in the requested terminal (' + normTarget + ').'
  };
}

export function resetTerminal(sessionId) {
  var sess = ss.getSession(sessionId);
  ss.cancelLaunches(sess);
  pt.dispose(sess);
  if (sess.activeChildProcess) {
    ss.killChildProcess(sess.activeChildProcess);
    sess.activeChildProcess = null;
  }
  for (var resetBgId in sess.backgroundTasks) {
    var resetTask = sess.backgroundTasks[resetBgId];
    if (resetTask && resetTask.childProcess) {
      ss.killChildProcess(resetTask.childProcess);
      resetTask.childProcess = null;
    }
  }
  if (sess.terminal) {
    try {
      sess.terminal.dispose();
    } catch (dispErr) {
      console.debug('[TERMINAL] Dispose main terminal on reset:', dispErr ? dispErr.message : dispErr);
    }
    sess.terminal = null;
  }
  if (sess.backgroundTerminal) {
    try {
      sess.backgroundTerminal.dispose();
    } catch (dispBgErr) {
      console.debug('[TERMINAL] Dispose bg terminal on reset:', dispBgErr ? dispBgErr.message : dispBgErr);
    }
    sess.backgroundTerminal = null;
  }
  sess.currentCwd = null;
  sess.backgroundCwd = null;
  sess.lastSessionOutput = '';
  sess.lastBackgroundOutput = '';
  sess.lastSessionActive = false;
  sess.lastBackgroundActive = false;
  sess.lastCheckedPosition = 0;
  sess.lastBackgroundCheckedPosition = 0;
  sess.activeExecId = null;
  sess.activeBackgroundExecId = null;
  sess.pendingInteractiveReader = null;
  sess.pendingInteractiveExecution = null;
  sess.backgroundTasks = {};
  sess.lastMainExecution = null;
  sess.lastBackgroundExecution = null;
}

export async function stopBackgroundTask(taskId, sessionId) {
  var sess = ss.getSession(sessionId);
  var task = sess.backgroundTasks[taskId];
  if (!task) {
    return { success: false, message: 'Background task not found: ' + taskId };
  }
  if (task.endedAt) return { success: false, message: 'Background task already ended: ' + taskId };
  if (sess.activeBackgroundExecId === taskId) {
    sess.activeBackgroundExecId = null;
    sess.lastBackgroundActive = false;
  }
  if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === taskId) {
    sess.lastBackgroundExecution.status = 'stopped';
    sess.lastBackgroundExecution.exitCode = 130;
    sess.lastBackgroundExecution.success = false;
    sess.lastBackgroundExecution.endedAt = Date.now();
  }
  if (task.childProcess) {
    ss.killChildProcess(task.childProcess);
    task.childProcess = null;
    task.status = 'cancelled';
    task.endedAt = Date.now();
    if (!task.exitEventSent) {
      task.exitEventSent = true;
      emitStopTerminalExit(sess, {
        type: 'terminal_exit',
        terminalId: taskId,
        taskId: taskId,
        exitCode: 130,
        stopped: true,
        cancelled: true,
        background: true,
        command: task.command || ''
      });
    }
    return { success: true, message: 'Background task ' + taskId + ' cancelled.' };
  }
  task.status = 'cancel_requested';
  if (!task.exitEventSent) {
    task.exitEventSent = true;
    emitStopTerminalExit(sess, {
      type: 'terminal_exit',
      terminalId: taskId,
      taskId: taskId,
      exitCode: 130,
      stopped: true,
      cancelled: true,
      background: true,
      command: task.command || ''
    });
  }
  if (sess.backgroundTerminal) {
    try {
      sess.backgroundTerminal.sendText('\u0003', false);
    } catch (catchErr) {
      console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
  } else if (sess.terminal) {
    try {
      sess.terminal.sendText('\u0003', false);
    } catch (catchErr) {
      console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
  }
  return { success: true, message: 'Background task ' + taskId + ' cancellation requested.' };
}
