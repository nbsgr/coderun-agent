// ==========================================
// TERMINAL INPUT TOOL
// ==========================================

import * as tm from '../terminalManager.js';

// Send interactive stdin text to the active terminal session
export async function* terminalInputTool(args, context) {
  var text = (args && args.text) || '';
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  yield { type: 'action', action: 'terminal_input', message: 'Sending input to terminal: ' + text };
  try {
    var result = await tm.sendTerminalInput(text, sessionId);
    yield {
      type: 'tool_result',
      tool: 'terminal_input',
      success: result.success !== false,
      stdout: result.stdout || '',
      output: result.output || '',
      interactive: result.interactive === true,
      message: result.message
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'terminal_input', success: false, message: err.message };
  }
}
