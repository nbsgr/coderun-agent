// ==========================================
// STOP TERMINAL TOOL
// ==========================================

import * as tm from '../terminalManager.js';

// Send interrupt signal (Ctrl+C) to foreground, background, or all session terminals
export async function* stopTerminalTool(args, context) {
  var sessionId = (context && context.sessionId) || (args && args._sessionId) || 'default';
  var target = (args && args.target) || 'foreground';
  if (args?.task_id !== undefined) {
    var id = args.task_id;
    var session = tm.getSession(sessionId);
    var task = typeof id === 'string' && session?.backgroundTasks && Object.hasOwn(session.backgroundTasks, id) && session.backgroundTasks[id];
    if (!task || !['running', 'submitted_to_terminal'].includes(task.status) ||
        (!task.childProcess && (session.activeBackgroundExecId !== id || !session.backgroundTerminal))) {
      yield { type: 'tool_result', tool: 'stop_terminal', success: false, message: 'No matching active background task in this session.' };
      return;
    }
    var stopped = await tm.stopBackgroundTask(id, sessionId);
    yield { type: 'tool_result', tool: 'stop_terminal', success: stopped.success !== false, target: 'background', task_id: id, message: stopped.message };
    return;
  }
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
