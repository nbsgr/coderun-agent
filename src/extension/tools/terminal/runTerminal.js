// ==========================================
// RUN TERMINAL TOOL
// ==========================================

import * as ps from '../pathSecurity.js';
import * as tm from '../terminalManager.js';
import * as th from '../shared/toolHelpers.js';
import * as server from '../../manager/terminal/applicationServer.js';

// Execute or inspect foreground/background commands in session-scoped VS Code terminals
export async function* runTerminalTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  var command = ((args && (args.command || args.cmd || args.commandLine)) || '').trim();
  var timeout = (args && args.timeout) || 30;
  var background = (args && args.background != null) ? Boolean(args.background) :
                   (args && args.is_background != null ? Boolean(args.is_background) :
                   (args && args.isDaemon != null ? Boolean(args.isDaemon) :
                   (args && args.daemon != null ? Boolean(args.daemon) : undefined)));
  var isInteractive = (args && args.is_interactive != null) ? Boolean(args.is_interactive) :
                      (args && args.interactive != null ? Boolean(args.interactive) :
                      (args && args.isInteractive != null ? Boolean(args.isInteractive) : undefined));

  if (!command) {
    yield { type: 'action', action: 'run_terminal', message: 'Checking terminal output...' };
    var checkResult = await tm.checkTerminalOutput(sessionId);
    yield {
      type: 'tool_result',
      tool: 'run_terminal',
      success: true,
      status: checkResult.status || 'checking',
      stdout: checkResult.stdout || '',
      stderr: checkResult.stderr || '',
      output: checkResult.stdout || '',
      interactive: checkResult.interactive === true,
      prompt_detected: checkResult.promptDetected === true,
      waiting_for_input: checkResult.waitingForInput === true,
      shell: checkResult.shell || tm.getShellName(sessionId),
      platform: checkResult.platform || tm.getPlatformName(),
      working_directory: workspace,
      exit_code: checkResult.exitCode,
      message: (checkResult.waitingForInput || checkResult.promptDetected)
        ? ('Terminal is waiting for user/prompt input:\n' + (checkResult.stdout || '(no new output)') +
           '\n\nStatus: ' + (checkResult.status || 'waiting_for_input') +
           '\n\nUse `terminal_input` with text to respond (e.g. "q" to exit a pager, or "y" to confirm), or `stop_terminal` to interrupt.')
        : (checkResult.status === 'active'
            ? ('Terminal command is still actively running. Current output:\n' + (checkResult.stdout || '(no new output)'))
            : ('Terminal session is active. Current output:\n' + (checkResult.stdout || '(no new output)')))
    };
    return;
  }

  var requestedCwd = (args && args.cwd) || null;
  if (requestedCwd) {
    if (requestedCwd === 'sandbox') {
      requestedCwd = '~/.coderun/sandbox';
    }
    var safeCwdCheck = ps.resolveSafePath(requestedCwd, workspace);
    if (!safeCwdCheck.safe) {
      yield {
        type: 'tool_result',
        tool: 'run_terminal',
        success: false,
        command: command,
        message: 'Security error: requested working directory is outside workspace and sandbox: ' + requestedCwd
      };
      return;
    }
    requestedCwd = safeCwdCheck.canonicalPath;
  }

  yield { type: 'action', action: 'run_terminal', message: 'Running command: ' + command };

  try {
    var url;
    if (args.readyUrl) {
      if (!background) throw new Error('readyUrl requires background=true.');
      url = await server.checkPort(args.readyUrl, context);
    }
    var result = await tm.executeCommand(command, timeout, background, isInteractive, sessionId, workspace, requestedCwd);
    var toolSuccess = result.exitCode === 0 || (result.exitCode == null && result.success === true &&
      Boolean(result.waitingForInput || result.submitted || result.status === 'running' || background));
    var toolExitCode = result.exitCode;
    var toolStderr = result.stderr || '';
    var toolStdout = result.stdout || '';
    var waitingForInput = result.waitingForInput === true;
    var interactive = result.interactive === true;
    var promptDetected = result.promptDetected === true;
    var status = result.status || (toolSuccess ? 'completed' : 'failed');
    var termOutcome = 'succeeded';
    if (result.timedOut === true) {
      termOutcome = 'timeout';
      toolSuccess = false;
    } else if (result.stopped === true || status === 'stopped') {
      termOutcome = 'stopped';
      toolSuccess = false;
    } else if (result.cancelled === true || status === 'cancelled') {
      termOutcome = 'cancelled';
      toolSuccess = false;
    } else if (status === 'unknown') {
      termOutcome = 'unknown';
      toolSuccess = false;
    } else if (!toolSuccess) {
      termOutcome = 'failed';
    }

    var readiness;
    if (url && toolSuccess) {
      var task = result.taskId && tm.getBackgroundTaskStatus(result.taskId, sessionId);
      readiness = await server.waitForServer(url, task, context);
      result.message = readiness.message + ' Task ID: ' + (result.taskId || 'unavailable');
      if (readiness.status !== 'ready') {
        toolSuccess = false;
        termOutcome = readiness.status === 'cancelled' ? 'cancelled' : 'failed';
      }
    }
    yield {
      type: 'tool_result',
      tool: 'run_terminal',
      success: toolSuccess,
      serverReadiness: readiness,
      status: status,
      outcomeStatus: termOutcome,
      interactive: interactive,
      prompt_detected: promptDetected,
      shell: result.shell || tm.getShellName(sessionId),
      platform: result.platform || tm.getPlatformName(),
      command: command,
      stdout: toolStdout,
      stderr: toolStderr,
      exit_code: toolExitCode,
      duration_ms: result.durationMs || 0,
      working_directory: result.workingDirectory || workspace,
      waiting_for_input: waitingForInput,
      background: result.background === true,
      task_id: result.taskId || undefined,
      url: readiness?.url || result.url || undefined,
      message: waitingForInput
        ? ('The command is waiting for your input:\n' + (toolStdout || '(no output yet)') + '\n\nStatus: ' + status +
           ' | Interactive: ' + interactive + ' | Prompt detected: ' + promptDetected +
           '\n\nUse `terminal_input` to respond to the prompt.')
        : ((result.background === true && result.message)
            ? result.message
            : (toolSuccess
                ? (toolStdout || toolStderr
                    ? 'Command completed successfully.'
                    : 'Command completed (no output).')
                : 'Command failed' +
                  (toolExitCode != null ? ' with exit code ' + toolExitCode : '') +
                  (toolStderr ? ': ' + toolStderr.trim().substring(0, 500) : '.'))),
      output: toolStdout,
      exitCode: toolExitCode
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'run_terminal',
      success: false,
      command: command,
      stdout: '',
      serverReadiness: args.readyUrl ? { status: 'failed' } : undefined,
      stderr: err.message,
      exit_code: null,
      duration_ms: 0,
      shell: tm.getShellName(sessionId),
      platform: tm.getPlatformName(),
      working_directory: workspace,
      message: 'Execution error: ' + err.message,
      output: '',
      exitCode: null
    };
  }
}
