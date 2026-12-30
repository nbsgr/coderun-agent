// foregroundRunner.js
// Executes foreground commands via VS Code Shell Integration, interactive TTY terminal, or child_process fallback.
// Pure functions, traditional function declarations only.

import * as ss from './sessionStore.js';
import * as sd from './shellDetector.js';
import * as id from './interactiveDetector.js';
import * as ob from './outputBuffer.js';
import * as pt from './processTerminal.js';
import * as tc from './terminalControls.js';

// ==========================================
// SHELL INTEGRATION, INTERACTIVE & FALLBACK
// ==========================================

export async function runShellIntegrationCommand(params) {
  var sess = params.sess;
  var shellIntegration = params.shellIntegration;
  var command = params.command;
  var timeout = params.timeout;
  var effectiveInteractive = params.effectiveInteractive;
  var shellName = params.shellName;
  var platformName = params.platformName;
  var cwd = params.cwd;
  var startedAt = params.startedAt;
  var sendEvent = params.sendEvent;

  var shellExecutionStarted = false;
  var execId = ss.nextExecutionId('term_exec_');
  var stdout = '';
  var stderr = '';
  var timeoutTimer = null;
  var promptSilenceTimer = null;
  var isTimedOut = false;
  var isWaitingForPrompt = false;
  var settled = false;
  var streamCancelled = false;

  try {
    ss.ensureGlobalShellEndListener();
    sess.activeExecId = execId;
    sess.lastCheckedPosition = (sess.lastSessionOutput || '').length;
    var execution = shellIntegration.executeCommand(command);
    ss.registerExecutionForExitCode(execution);
    shellExecutionStarted = true;
    var stream = execution.read();
    sess.pendingInteractiveExecution = execution;

    if (sendEvent) {
      sendEvent({
        type: 'terminal_start',
        terminalId: execId,
        command: command,
        shell: shellName,
        platform: platformName,
        cwd: cwd,
        interactive: effectiveInteractive
      });
    }

    var timeoutMs = timeout * 1000;

    function cancelSiStream() {
      if (streamCancelled) return;
      streamCancelled = true;
      if (stream && typeof stream.return === 'function') {
        try {
          stream.return().catch(function onSiReturnErr(retErr) {
            console.debug('[TERMINAL] Stream return cleanup:', retErr ? retErr.message : retErr);
          });
        } catch (retSyncErr) {
          console.debug('[TERMINAL] Stream return sync cleanup:', retSyncErr ? retSyncErr.message : retSyncErr);
        }
      }
    }

    function clearTimers() {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (promptSilenceTimer) {
        clearTimeout(promptSilenceTimer);
        promptSilenceTimer = null;
      }
    }

    function createStreamTimeoutPromise() {
      function executor(resolve, reject) {
        timeoutTimer = setTimeout(async function onStreamTimeout() {
          if (settled || isWaitingForPrompt) return;
          settled = true;
          isTimedOut = true;
          clearTimers();
          cancelSiStream();
          try {
            await tc.stopTerminal(sess.id, 'foreground');
          } catch (catchErr) {
            console.debug('[TERMINAL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
          }
          reject(new Error('Shell integration execution timed out after ' + timeout + 's (process cancelled)'));
        }, timeoutMs);
      }
      return new Promise(executor);
    }

    function armPromptSilence(resolveStream) {
      if (settled) return;
      if (promptSilenceTimer) {
        clearTimeout(promptSilenceTimer);
        promptSilenceTimer = null;
      }
      if (!effectiveInteractive) {
        return;
      }
      var pCheck = id.detectPrompt(stdout);
      var shouldArm = Boolean(pCheck.interactive || stdout.length > 0);
      if (!shouldArm) {
        return;
      }
      var waitDelay = pCheck.interactive ? 900 : 1200;
      promptSilenceTimer = setTimeout(function onPromptDetected() {
        if (settled) return;
        settled = true;
        isWaitingForPrompt = true;
        sess.lastSessionActive = true;
        clearTimers();
        // Keep readLoop() running so terminal_input captures subsequent stdout
        resolveStream(null);
      }, waitDelay);
    }

    function consumeStream() {
      function streamExecutor(resolve) {
        async function readLoop() {
          try {
            if (effectiveInteractive && !settled) {
              promptSilenceTimer = setTimeout(function onSilentInteractiveStart() {
                if (settled) return;
                settled = true;
                isWaitingForPrompt = true;
                sess.lastSessionActive = true;
                clearTimers();
                resolve(null);
              }, 1500);
            }
            for await (var chunk of stream) {
              if (streamCancelled) break;
              var cleanChunk = ob.stripAnsi(String(chunk));
              if (cleanChunk) {
                stdout += cleanChunk;
                sess.lastSessionOutput = ob.appendCappedOutput(sess.lastSessionOutput, cleanChunk);
                if (isWaitingForPrompt && sess.lastMainExecution) {
                  sess.lastMainExecution.stdout = ob.appendCappedOutput(sess.lastMainExecution.stdout, cleanChunk);
                }
                if (sendEvent) {
                  sendEvent({ type: 'terminal_output', terminalId: execId, chunk: cleanChunk });
                }
                armPromptSilence(resolve);
              }
            }
            if (promptSilenceTimer) {
              clearTimeout(promptSilenceTimer);
              promptSilenceTimer = null;
            }
            if (streamCancelled) return;
            var code = await ss.resolveExecutionExitCode(execution);
            var finalCode = typeof code === 'number' ? code : null;

            if (isWaitingForPrompt) {
              sess.lastSessionActive = false;
              sess.activeExecId = null;
              sess.pendingInteractiveExecution = null;
              if (sess.lastMainExecution) {
                sess.lastMainExecution.exitCode = finalCode;
                sess.lastMainExecution.success = finalCode === 0;
                sess.lastMainExecution.status = finalCode == null ? 'unknown' : (finalCode === 0 ? 'completed' : 'failed');
                sess.lastMainExecution.endedAt = Date.now();
                sess.lastMainExecution.waitingForInput = false;
              }
              if (sendEvent) {
                sendEvent({
                  type: 'terminal_exit',
                  terminalId: execId,
                  exitCode: finalCode,
                  duration: Date.now() - startedAt,
                  shell: shellName,
                  platform: platformName,
                  cwd: cwd,
                  command: command
                });
              }
              return;
            }

            if (!settled) {
              settled = true;
              clearTimers();
              resolve(finalCode);
            }
          } catch (err) {
            clearTimers();
            console.warn('[TERMINAL] Shell integration stream read error:', err ? err.message : err);
            sess.lastSessionActive = false;
            sess.activeExecId = null;
            sess.pendingInteractiveExecution = null;
            if (!settled) {
              settled = true;
              resolve(-1);
            }
          }
        }
        readLoop();
      }
      return new Promise(streamExecutor);
    }

    var exitCode = null;
    try {
      exitCode = await Promise.race([consumeStream(), createStreamTimeoutPromise()]);
    } finally {
      clearTimers();
    }

    var durationMs = Date.now() - startedAt;
    if (!isWaitingForPrompt) {
      sess.activeExecId = null;
      sess.lastSessionActive = false;
      sess.pendingInteractiveExecution = null;
      if (sendEvent) {
        sendEvent({
          type: 'terminal_exit',
          terminalId: execId,
          exitCode: exitCode,
          duration: durationMs,
          shell: shellName,
          platform: platformName,
          cwd: cwd,
          command: command
        });
      }
    } else {
      sess.lastCheckedPosition = (sess.lastSessionOutput || '').length;
    }

    var promptCheck = id.detectPrompt(stdout);
    var isSuccess = !isTimedOut && (isWaitingForPrompt || exitCode === 0);
    var finalStatus = isWaitingForPrompt ? 'waiting_for_input' : (isSuccess ? 'completed' : 'failed');
    if (!isWaitingForPrompt && !isTimedOut && exitCode == null) finalStatus = 'unknown';

    var siResult = {
      taskId: execId,
      shell: shellName,
      platform: platformName,
      command: command,
      stdout: stdout,
      stderr: stderr,
      exitCode: isWaitingForPrompt ? null : exitCode,
      durationMs: durationMs,
      success: isSuccess,
      workingDirectory: cwd,
      method: 'shell_integration',
      interactive: promptCheck.interactive || isWaitingForPrompt,
      promptDetected: promptCheck.promptDetected || isWaitingForPrompt,
      waitingForInput: isWaitingForPrompt,
      status: finalStatus
    };
    sess.lastMainExecution = {
      command: command,
      stdout: stdout,
      stderr: stderr,
      exitCode: isWaitingForPrompt ? null : exitCode,
      durationMs: durationMs,
      success: isSuccess,
      status: finalStatus,
      startedAt: startedAt,
      endedAt: isWaitingForPrompt ? null : Date.now(),
      cwd: cwd,
      shell: shellName,
      platform: platformName,
      method: 'shell_integration',
      interactive: promptCheck.interactive || isWaitingForPrompt,
      waitingForInput: isWaitingForPrompt,
      promptDetected: promptCheck.promptDetected || isWaitingForPrompt,
      background: false
    };
    return siResult;
  } catch (siErr) {
    console.warn('[TERMINAL] Shell integration execution error:', siErr.message);
    sess.activeExecId = null;
    if (!shellExecutionStarted) {
      return null;
    }

    var failDurationMs = Date.now() - startedAt;
    if (sendEvent) {
      sendEvent({ type: 'terminal_error', terminalId: execId, message: siErr.message, shell: shellName, platform: platformName });
    }
    var fallbackExitCode = isTimedOut ? -1 : (typeof execution.exitCode === 'number' ? execution.exitCode : -1);
    var isRealSuccess = fallbackExitCode === 0;
    var siFailResult = {
      taskId: execId,
      shell: shellName,
      platform: platformName,
      command: command,
      stdout: stdout,
      stderr: siErr.message,
      exitCode: fallbackExitCode,
      durationMs: failDurationMs,
      success: isRealSuccess,
      workingDirectory: cwd,
      method: 'shell_integration',
      error: siErr.message,
      status: isTimedOut ? 'timed_out' : (isRealSuccess ? 'completed' : 'failed'),
      observationError: !isTimedOut && !isRealSuccess
    };
    sess.lastMainExecution = {
      command: command,
      stdout: stdout,
      stderr: siErr.message,
      exitCode: fallbackExitCode,
      durationMs: failDurationMs,
      success: isRealSuccess,
      status: isTimedOut ? 'timed_out' : (isRealSuccess ? 'completed' : 'failed'),
      startedAt: startedAt,
      endedAt: Date.now(),
      cwd: cwd,
      shell: shellName,
      platform: platformName,
      method: 'shell_integration',
      background: false
    };
    return siFailResult;
  }
}

export function runInteractiveTerminalFallback(params) {
  var sess = params.sess;
  var terminal = params.terminal;
  var targetCwd = params.targetCwd;
  var isSameCwd = params.isSameCwd;
  var shellName = params.shellName;
  var platformName = params.platformName;
  var command = params.command;
  var cwd = params.cwd;
  var startedAt = params.startedAt;
  var sendEvent = params.sendEvent;

  if (targetCwd && !isSameCwd && terminal) {
    terminal.sendText(sd.getCdCommand(targetCwd, shellName), true);
  }
  if (terminal) {
    terminal.sendText(command, true);
  }
  var interactiveExecId = ss.nextExecutionId('term_interactive_');
  sess.lastSessionActive = true;
  sess.activeExecId = interactiveExecId;
  if (sendEvent) {
    sendEvent({
      type: 'terminal_start',
      terminalId: interactiveExecId,
      command: command,
      shell: shellName,
      platform: platformName,
      cwd: cwd,
      interactive: true
    });
  }
  var interactiveResult = {
    taskId: interactiveExecId,
    shell: shellName,
    platform: platformName,
    command: command,
    stdout: 'Interactive command running in VS Code terminal.',
    stderr: '',
    exitCode: null,
    durationMs: Date.now() - startedAt,
    success: true,
    workingDirectory: cwd,
    interactive: true,
    status: 'running',
    submitted: true,
    message: 'Interactive command submitted to VS Code terminal.'
  };
  sess.lastMainExecution = {
    command: command,
    stdout: 'Interactive command running in VS Code terminal.',
    stderr: '',
    exitCode: null,
    durationMs: Date.now() - startedAt,
    success: true,
    status: 'waiting_for_input',
    startedAt: startedAt,
    endedAt: null,
    cwd: cwd,
    shell: shellName,
    platform: platformName,
    method: 'interactive_direct',
    interactive: true,
    waitingForInput: true,
    promptDetected: true,
    background: false
  };
  return interactiveResult;
}

export async function runChildProcessFallback(params) {
  var sess = params.sess;
  var command = params.command;
  var timeout = params.timeout;
  var shellName = params.shellName;
  var platformName = params.platformName;
  var cwd = params.cwd;
  var startedAt = params.startedAt;
  var sendEvent = params.sendEvent;

  var fallbackExecId = ss.nextExecutionId('term_fallback_');
  function interrupt() {
    if (sess.activeExecId === fallbackExecId) tc.stopTerminal(sess.id, 'foreground');
  }
  var view = pt.start(sess, false, fallbackExecId, command, cwd, interrupt);
  sess.activeExecId = fallbackExecId;
  if (sendEvent) {
    sendEvent({
      type: 'terminal_start',
      terminalId: fallbackExecId,
      terminalName: view?.name,
      command: command,
      shell: shellName,
      platform: platformName,
      cwd: cwd,
      fallback: true
    });
  }

  var shellSpec = sd.resolveShellExecutableArgs(shellName, command);
  try {
    var chunksSent = 0;
    function onFallbackChunk(chunk) {
      if (!chunk) return;
      var clean = ob.stripAnsi(chunk);
      view?.write(clean);
      if (clean) chunksSent++;
      if (clean && sendEvent) {
        sendEvent({ type: 'terminal_output', terminalId: fallbackExecId, chunk: clean });
      }
    }
    var cpResult = await ob.createExecFilePromise(shellSpec.shellExe, shellSpec.fullArgs, cwd, timeout, sess, onFallbackChunk);

    var fbStdout = ob.stripAnsi(cpResult.stdout || '');
    var fbStderr = ob.stripAnsi(cpResult.stderr || '');
    var fbExitCode = cpResult.exitCode;
    if (sess.activeExecId !== fallbackExecId) {
      view?.finish(130);
      return { taskId: fallbackExecId, command, stdout: fbStdout, stderr: fbStderr, exitCode: 130,
        success: false, stopped: true, status: 'stopped', durationMs: Date.now() - startedAt };
    }
    if (!chunksSent) {
      view?.write(fbStdout);
      view?.write(fbStderr);
    }
    view?.finish(fbExitCode);
    var fbDurationMs = Date.now() - startedAt;

    sess.lastSessionOutput = ob.appendCappedOutput(sess.lastSessionOutput, fbStdout);

    if (sendEvent && chunksSent === 0) {
      if (fbStdout) sendEvent({ type: 'terminal_output', terminalId: fallbackExecId, chunk: fbStdout });
      if (fbStderr) sendEvent({ type: 'terminal_output', terminalId: fallbackExecId, chunk: fbStderr });
    }
    if (sendEvent) {
      sendEvent({
        type: 'terminal_exit',
        terminalId: fallbackExecId,
        exitCode: fbExitCode,
        duration: fbDurationMs,
        shell: shellName,
        platform: platformName,
        cwd: cwd,
        command: command,
        fallback: true
      });
    }

    sess.activeExecId = null;
    var fbResult = {
      taskId: fallbackExecId,
      shell: shellName,
      platform: platformName,
      command: command,
      stdout: fbStdout,
      stderr: fbStderr,
      exitCode: fbExitCode,
      durationMs: fbDurationMs,
      success: fbExitCode === 0,
      workingDirectory: cwd,
      method: 'execFile_fallback',
      status: fbExitCode === 0 ? 'completed' : 'failed'
    };
    sess.lastMainExecution = {
      command: command,
      stdout: fbStdout,
      stderr: fbStderr,
      exitCode: fbExitCode,
      durationMs: fbDurationMs,
      success: fbExitCode === 0,
      status: fbExitCode === 0 ? 'completed' : 'failed',
      startedAt: startedAt,
      endedAt: Date.now(),
      cwd: cwd,
      shell: shellName,
      platform: platformName,
      method: 'execFile_fallback',
      background: false
    };
    return fbResult;
  } catch (cpErr) {
    view?.write(cpErr.message);
    view?.finish(-1);
    sess.activeExecId = null;
    var errDuration = Date.now() - startedAt;
    if (sendEvent) {
      sendEvent({
        type: 'terminal_error',
        terminalId: fallbackExecId,
        message: cpErr.message,
        shell: shellName,
        platform: platformName
      });
    }
    var cpFailResult = {
      taskId: fallbackExecId,
      shell: shellName,
      platform: platformName,
      command: command,
      stdout: '',
      stderr: cpErr.message,
      exitCode: -1,
      durationMs: errDuration,
      success: false,
      workingDirectory: cwd,
      method: 'execFile_fallback',
      error: cpErr.message,
      status: 'failed'
    };
    sess.lastMainExecution = {
      command: command,
      stdout: '',
      stderr: cpErr.message,
      exitCode: -1,
      durationMs: errDuration,
      success: false,
      status: 'failed',
      startedAt: startedAt,
      endedAt: Date.now(),
      cwd: cwd,
      shell: shellName,
      platform: platformName,
      method: 'execFile_fallback',
      background: false
    };
    return cpFailResult;
  }
}
