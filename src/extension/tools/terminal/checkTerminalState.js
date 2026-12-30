// ==========================================
// CHECK TERMINAL STATE TOOL
// ==========================================

import * as tm from '../terminalManager.js';

// Inspect execution status, exit code, and output for main or background terminal
export async function* checkTerminalStateTool(args, context) {
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  var isBackground = false;
  if (args && (args.background === true || args.terminal === 'background' || args.terminal === 'bg')) {
    isBackground = true;
  }
  var termType = isBackground ? 'background' : 'main';
  yield {
    type: 'action',
    action: 'check_terminal_state',
    message: 'Checking state of ' + (isBackground ? 'background terminal (CodeRun(BG))' : 'main terminal (CodeRun(main))')
  };
  try {
    var state = await tm.getTerminalState(sessionId, { background: isBackground });
    yield {
      type: 'tool_result',
      tool: 'check_terminal_state',
      success: true,
      terminal: state.terminal || termType,
      task_id: state.taskId,
      terminal_name: state.terminalName || (isBackground ? 'CodeRun(BG)' : 'CodeRun(main)'),
      command: state.command || '',
      last_command: state.command || '',
      has_executed_command: state.has_executed_command === true,
      stdout: state.stdout || '',
      stderr: state.stderr || '',
      output: state.output || state.stdout || '',
      exit_code: state.exit_code,
      exit_code_zero: state.exit_code_zero === true,
      status: state.status || 'idle',
      waiting_for_input: state.waiting_for_input === true,
      duration_ms: state.duration_ms || 0,
      working_directory: state.working_directory || '',
      cwd: state.working_directory || '',
      shell: state.shell || '',
      platform: state.platform || '',
      message: state.message || ''
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'check_terminal_state',
      success: false,
      terminal: termType,
      message: 'Failed to retrieve terminal state: ' + err.message
    };
  }
}
