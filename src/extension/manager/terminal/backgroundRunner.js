// backgroundRunner.js
// Executes background terminal tasks via Shell Integration or headless child_process and sniffs server URLs.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import * as sl from './settleBackgroundLaunch.js';
import * as ss from './sessionStore.js';
import * as sd from './shellDetector.js';
import * as ob from './outputBuffer.js';
import * as pt from './processTerminal.js';

// ==========================================
// BACKGROUND TERMINAL & DAEMON RUNNER
// ==========================================

// Emit terminal_exit and notify history listeners at most once per background task
function dispatchBackgroundExitOnce(sess, taskObj, payload) {
  if (!taskObj || taskObj.exitEventSent) return;
  delete taskObj.stdout;
  delete taskObj.stderr;
  taskObj.exitEventSent = true;
  if (sess?.activeBackgroundExecId === taskObj.id) {
    sess.activeBackgroundExecId = null;
    sess.lastBackgroundActive = false;
  }
  if (sess && typeof sess.onTerminalExitCallback === 'function') {
    try {
      sess.onTerminalExitCallback(payload);
    } catch (cbErr) {
      console.debug('[TERMINAL] Exit history callback skipped:', cbErr ? cbErr.message : cbErr);
    }
  }
  if (sess && typeof sess.sendEventCallback === 'function') {
    sess.sendEventCallback(payload);
  }
}

export async function runBackgroundExecution(params) {
  var sess = params.sess;
  var command = params.command;
  var bgTerminal = params.bgTerminal;
  var shellName = params.shellName;
  var platformName = params.platformName;
  var cwd = params.cwd;
  var sessionId = params.sessionId;
  var startedAt = params.startedAt;
  var sendEvent = params.sendEvent;

  var bgExecId = ss.nextExecutionId('term_bg_');
  // An isolated child must not take input ownership from a busy terminal.
  var owner = sess.backgroundTasks[sess.activeBackgroundExecId];
  if (!owner || (owner.status !== 'running' && owner.status !== 'submitted_to_terminal')) {
    sess.activeBackgroundExecId = bgExecId;
    sess.lastBackgroundActive = true;
  }
  var detectedUrl = null;
  var bgStdout = '';
  var bgStderr = '';
  var shellSpec = sd.resolveShellExecutableArgs(shellName, command);
  var bgProcess = null;

  if (sendEvent) {
    sendEvent({
      type: 'terminal_start',
      terminalId: bgExecId,
      command: command,
      shell: shellName,
      platform: platformName,
      cwd: cwd,
      background: true,
      terminalName: bgTerminal ? bgTerminal.name : ('CodeRun Background (' + (sessionId || 'default') + ')')
    });
  }

  var bgShellIntegration = null;
  if (bgTerminal) {
    bgShellIntegration = bgTerminal.shellIntegration;
    if (!bgShellIntegration && typeof vscode.window.onDidChangeTerminalShellIntegration === 'function') {
      var launch = await ss.awaitIntegration(sess, true, sd.waitForShellIntegration(bgTerminal, 1500));
      if (launch.cancelled) {
        if (sess.activeBackgroundExecId === bgExecId) {
          sess.activeBackgroundExecId = null;
          sess.lastBackgroundActive = false;
        }
        return { command, taskId: bgExecId, background: true, success: false, stopped: true, status: 'stopped', exitCode: 130 };
      }
      bgShellIntegration = launch.integration;
    }
  }

  var bgHasActiveTask = false;
  for (var chkBgKey in sess.backgroundTasks) {
    var chkBgTask = sess.backgroundTasks[chkBgKey];
    if (chkBgTask && (chkBgTask.status === 'running' || chkBgTask.status === 'submitted_to_terminal')) {
      bgHasActiveTask = true;
      break;
    }
  }

  if (bgTerminal && bgShellIntegration && !bgHasActiveTask) {
    try {
      ss.ensureGlobalShellEndListener();
      var bgExecution = bgShellIntegration.executeCommand(command);
      ss.registerExecutionForExitCode(bgExecution);
      var bgStream = bgExecution.read();
      sess.backgroundTasks[bgExecId] = {
        id: bgExecId,
        command: command,
        status: 'running',
        startedAt: startedAt,
        childProcess: null,
        terminal: bgTerminal,
        cwd, stdout: '', stderr: '',
        execution: bgExecution,
        url: null
      };

      async function readBgStream() {
        try {
          for await (var chunk of bgStream) {
            var cleanChunk = ob.stripAnsi(String(chunk));
            if (cleanChunk) {
              bgStdout = ob.appendCappedOutput(bgStdout, cleanChunk);
              if (sess.backgroundTasks[bgExecId]) sess.backgroundTasks[bgExecId].stdout = bgStdout;
              sess.lastBackgroundOutput = ob.appendCappedOutput(sess.lastBackgroundOutput, cleanChunk);
              if (!detectedUrl) {
                var m = bgStdout.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):[0-9]+/i);
                if (m) {
                  detectedUrl = m[0].replace('0.0.0.0', 'localhost');
                  if (sess.backgroundTasks[bgExecId]) {
                    sess.backgroundTasks[bgExecId].url = detectedUrl;
                  }
                }
              }
              if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId) {
                sess.lastBackgroundExecution.stdout = bgStdout;
                if (detectedUrl) sess.lastBackgroundExecution.url = detectedUrl;
              }
              if (sendEvent) {
                sendEvent({ type: 'terminal_output', terminalId: bgExecId, chunk: cleanChunk, background: true });
              }
            }
          }
          var code = await ss.resolveExecutionExitCode(bgExecution);
          var taskObj = sess.backgroundTasks[bgExecId];
          if (taskObj) {
            var wasCancelled = taskObj.status === 'cancelled' || taskObj.status === 'cancel_requested';
            if (!wasCancelled) {
              taskObj.status = code == null ? 'unknown' : (code === 0 ? 'completed' : 'failed');
              taskObj.exitCode = code;
            }
            taskObj.endedAt = Date.now();
            if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId && !wasCancelled) {
              sess.lastBackgroundExecution.status = taskObj.status;
              sess.lastBackgroundExecution.exitCode = code;
              sess.lastBackgroundExecution.success = code === 0;
              sess.lastBackgroundExecution.endedAt = Date.now();
              sess.lastBackgroundExecution.durationMs = Date.now() - startedAt;
            }
            dispatchBackgroundExitOnce(sess, taskObj, {
              type: 'terminal_exit',
              terminalId: bgExecId,
              taskId: bgExecId,
              exitCode: wasCancelled ? 130 : code,
              stopped: wasCancelled,
              cancelled: wasCancelled,
              duration: Date.now() - startedAt,
              shell: shellName,
              platform: platformName,
              cwd: cwd,
              command: command,
              background: true
            });
          }
        } catch (bgStreamErr) {
          console.debug('[TERMINAL] Background Shell Integration stream error:', bgStreamErr ? bgStreamErr.message : bgStreamErr);
          var failedTaskObj = sess.backgroundTasks[bgExecId];
          if (failedTaskObj) {
            var errCancelled = failedTaskObj.status === 'cancelled' || failedTaskObj.status === 'cancel_requested';
            if (!errCancelled) {
              failedTaskObj.status = 'failed';
              failedTaskObj.exitCode = -1;
            }
            failedTaskObj.endedAt = Date.now();
            if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId && !errCancelled) {
              sess.lastBackgroundExecution.status = 'failed';
              sess.lastBackgroundExecution.exitCode = -1;
              sess.lastBackgroundExecution.success = false;
              sess.lastBackgroundExecution.endedAt = Date.now();
              sess.lastBackgroundExecution.durationMs = Date.now() - startedAt;
            }
            dispatchBackgroundExitOnce(sess, failedTaskObj, {
              type: 'terminal_exit',
              terminalId: bgExecId,
              taskId: bgExecId,
              exitCode: errCancelled ? 130 : -1,
              stopped: errCancelled,
              cancelled: errCancelled,
              duration: Date.now() - startedAt,
              shell: shellName,
              platform: platformName,
              cwd: cwd,
              command: command,
              background: true
            });
          }
        }
      }
      // Short commands can finish before server discovery times out.
      var waitTimer;
      function waitForServer(resolve) {
        waitTimer = setTimeout(resolve, 1500);
      }
      try {
        await Promise.race([readBgStream(), new Promise(waitForServer)]);
      } finally {
        clearTimeout(waitTimer);
      }

      var taskRecord = sess.backgroundTasks[bgExecId];
      var finalUrl = detectedUrl || (taskRecord ? taskRecord.url : null);
      var bgSiResult = {
        shell: shellName,
        platform: platformName,
        command: command,
        taskId: bgExecId,
        url: finalUrl,
        stdout: bgStdout,
        stderr: bgStderr,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        success: true,
        workingDirectory: cwd,
        background: true,
        status: 'running',
        terminalName: bgTerminal.name,
        message: finalUrl
          ? ('Background server started and listening on ' + finalUrl + ' (taskId: ' + bgExecId + ').')
          : ('Background command started in terminal ' + bgTerminal.name + ' (taskId: ' + bgExecId + ').')
      };
      sess.lastBackgroundExecution = {
        command: command,
        stdout: bgStdout,
        stderr: bgStderr,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        success: true,
        status: 'running',
        startedAt: startedAt,
        endedAt: null,
        cwd: cwd,
        shell: shellName,
        platform: platformName,
        taskId: bgExecId,
        url: finalUrl,
        background: true
      };
      return sl.settleBackgroundLaunch(sess, bgSiResult, taskRecord);
    } catch (bgSiErr) {
      if (bgExecution) {
        if (sess.activeBackgroundExecId === bgExecId) {
          sess.activeBackgroundExecId = null;
          sess.lastBackgroundActive = false;
        }
        throw new Error('Background command submitted but output tracking failed. Check the terminal before retrying. ' + bgSiErr.message);
      }
      console.warn('[TERMINAL] Background shell integration failed, falling back:', bgSiErr.message);
    }
  }

  function interrupt() {
    var task = sess.backgroundTasks[bgExecId];
    if (!task?.childProcess || task.endedAt) return;
    task.status = 'cancel_requested';
    ss.killChildProcess(task.childProcess);
  }
  var view = pt.start(sess, true, bgExecId, command, cwd, interrupt);
  try {
    var spawnOptions = {
      cwd: cwd || undefined,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    };
    var launchError;
    function onLaunchError(error) {
      launchError = error;
      view?.write(error.message);
      bgStderr = ob.appendCappedOutput(bgStderr, error.message);
    }
    function onBgExit(code, signal) {
      var error = launchError || (code === 0 ? null : { code: code ?? (signal ? 130 : 1) });
      var t = sess.backgroundTasks[bgExecId];
      var stopped = t?.status === 'cancelled' || t?.status === 'cancel_requested';
      view?.finish(stopped ? 130 : error ? error.code ?? 1 : 0);
      if (t) {
        t.childProcess = null;
        if (stopped) {
          t.status = 'cancelled';
          t.exitCode = 130;
        }
        var childCancelled = t.status === 'cancelled' || t.status === 'cancel_requested';
        if (!childCancelled) {
          t.status = error ? 'failed' : 'completed';
          t.exitCode = error ? (error.code != null ? error.code : 1) : 0;
        }
        t.endedAt = Date.now();
        if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId) {
          sess.lastBackgroundExecution.status = t.status;
          sess.lastBackgroundExecution.exitCode = t.exitCode;
          sess.lastBackgroundExecution.endedAt = t.endedAt;
          sess.lastBackgroundExecution.durationMs = Date.now() - startedAt;
          sess.lastBackgroundExecution.success = !error && !childCancelled;
        }
        dispatchBackgroundExitOnce(sess, t, {
          type: 'terminal_exit',
          terminalId: bgExecId,
          taskId: bgExecId,
          exitCode: childCancelled ? 130 : t.exitCode,
          stopped: childCancelled,
          cancelled: childCancelled,
          duration: Date.now() - startedAt,
          shell: shellName,
          platform: platformName,
          cwd: cwd,
          command: command,
          background: true
        });
      }
    }
    bgProcess = spawn(shellSpec.shellExe, shellSpec.fullArgs, spawnOptions);
    bgProcess.once('error', onLaunchError);
    bgProcess.once('close', onBgExit);
    // Register before the first await, so a short command cannot finish unobserved.
    sess.backgroundTasks[bgExecId] = { id: bgExecId, command, cwd, startedAt, status: 'running', childProcess: bgProcess,
      terminalName: view?.name, stdout: '', stderr: '' };
    if (bgProcess && bgProcess.stdout) {
      function onBgStdoutData(chunk) {
        var cleanChunk = ob.stripAnsi(chunk.toString());
        view?.write(cleanChunk);
        bgStdout = ob.appendCappedOutput(bgStdout, cleanChunk);
        if (sess.backgroundTasks[bgExecId]) sess.backgroundTasks[bgExecId].stdout = bgStdout;
        sess.lastBackgroundOutput = ob.appendCappedOutput(sess.lastBackgroundOutput, cleanChunk);
        if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId) {
          sess.lastBackgroundExecution.stdout = bgStdout;
        }
        if (sendEvent && cleanChunk) {
          sendEvent({ type: 'terminal_output', terminalId: bgExecId, chunk: cleanChunk, background: true });
        }
      }
      bgProcess.stdout.setEncoding('utf8');
      bgProcess.stdout.on('data', onBgStdoutData);
    }
    if (bgProcess && bgProcess.stderr) {
      function onBgStderrData(chunk) {
        var cleanChunk = ob.stripAnsi(chunk.toString());
        view?.write(cleanChunk);
        bgStderr = ob.appendCappedOutput(bgStderr, cleanChunk);
        if (sess.backgroundTasks[bgExecId]) sess.backgroundTasks[bgExecId].stderr = bgStderr;
        sess.lastBackgroundOutput = ob.appendCappedOutput(sess.lastBackgroundOutput, cleanChunk);
        if (sess.lastBackgroundExecution && sess.lastBackgroundExecution.taskId === bgExecId) {
          sess.lastBackgroundExecution.stderr = bgStderr;
        }
        if (sendEvent && cleanChunk) {
          sendEvent({ type: 'terminal_output', terminalId: bgExecId, chunk: cleanChunk, background: true });
        }
      }
      bgProcess.stderr.setEncoding('utf8');
      bgProcess.stderr.on('data', onBgStderrData);
    }
  } catch (catchErr) {
    console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
  }

  if (bgProcess) {
    for (var sniffIter = 0; sniffIter < 30; sniffIter++) {
      if (/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):[0-9]+/i.test(bgStdout + ' ' + bgStderr)) {
        break;
      }
      if (sess.backgroundTasks[bgExecId]?.endedAt) break;
      await ob.sleep(100);
    }
  }

  var urlMatch = (bgStdout + ' ' + bgStderr).match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):[0-9]+/i);
  if (urlMatch) {
    detectedUrl = urlMatch[0].replace('0.0.0.0', 'localhost');
  }

  if (!bgProcess) {
    view?.finish(-1);
    if (sess.activeBackgroundExecId === bgExecId) {
      sess.lastBackgroundActive = false;
      sess.activeBackgroundExecId = null;
    }
    throw new Error('[TERMINAL] Background command did not start');
  }
  var task = sess.backgroundTasks[bgExecId];
  if (task) task.url = detectedUrl;

  var bgResult2 = {
    terminalName: view?.name,
    shell: shellName,
    platform: platformName,
    command: command,
    taskId: bgExecId,
    url: detectedUrl,
    stdout: bgStdout,
    stderr: bgStderr,
    exitCode: null,
    durationMs: Date.now() - startedAt,
    success: true,
    workingDirectory: cwd,
    background: true,
    status: bgProcess ? 'running' : 'submitted_to_terminal',
    message: detectedUrl
      ? ('Background server started and listening on ' + detectedUrl + ' (taskId: ' + bgExecId + ').')
      : ('Background command started successfully (taskId: ' + bgExecId + ').')
  };
  sess.lastBackgroundExecution = {
    command: command,
    stdout: bgStdout,
    stderr: bgStderr,
    exitCode: null,
    durationMs: Date.now() - startedAt,
    success: true,
    status: bgProcess ? 'running' : 'submitted_to_terminal',
    startedAt: startedAt,
    endedAt: null,
    cwd: cwd,
    shell: shellName,
    platform: platformName,
    taskId: bgExecId,
    url: detectedUrl,
    background: true
  };
  return sl.settleBackgroundLaunch(sess, bgResult2, task);
}
