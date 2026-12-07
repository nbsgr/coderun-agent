// ==========================================
// STOP TERMINAL TOOL
// ==========================================

import * as tm from '../terminalManager.js';

// Send interrupt signal (Ctrl+C) to foreground, background, or all session terminals
export async function* stopTerminalTool(args, context) {
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  var target = (args && args.target) || 'foreground';
  var targetLabel = target === 'all'
    ? 'all terminals'
    : (target === 'background' || target === 'bg' ? 'CodeRun(BG)' : 'CodeRun(main)');
  yield { type: 'action', action: 'stop_terminal', message: 'Stopping terminal process (Ctrl+C) on ' + targetLabel };
  try {
    var result = await tm.stopTerminal(sessionId, target);
    yield { type: 'tool_result', tool: 'stop_terminal', success: result.success !== false, target: target, message: result.message };
  } catch (err) {
    yield { type: 'tool_result', tool: 'stop_terminal', success: false, message: err.message };
  }
}
