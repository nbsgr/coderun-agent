// ==========================================
// TERMINAL INPUT TOOL
// ==========================================

import * as tm from '../terminalManager.js';

// Send interactive stdin text to the active terminal session
export async function* terminalInputTool(args, context) {
  var text = (args && args.text) || '';
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  var addNewLine = (args && typeof args.add_newline === 'boolean') ? args.add_newline : undefined;
  var useBackground = (args && typeof args.background === 'boolean') ? args.background : undefined;

  yield { type: 'action', action: 'terminal_input', message: 'Sending input to terminal: ' + text };
  try {
    var result = await tm.sendTerminalInput(text, sessionId, addNewLine, useBackground);
    yield {
      type: 'tool_result',
      tool: 'terminal_input',
      success: result.success !== false,
      status: result.status || 'waiting_for_input',
      stdout: result.stdout || '',
      output: result.output || '',
      interactive: result.interactive === true,
      waiting_for_input: result.waitingForInput === true,
      message: result.message
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'terminal_input', success: false, message: err.message };
  }
}
