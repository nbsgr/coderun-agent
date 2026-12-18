// ==========================================
// KEEP HOST LIFECYCLE EVENTS OUT OF SNAPSHOT SAVES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ce from '../../src/UI/manager/chats/chatStreamEngine.js';

function checkLifecycleEvents() {
  var before = globalThis.window;
  var saves = 0;
  function saveConversationMessageBatch() { saves++; }
  globalThis.window = { saveConversationMessageBatch };
  try {
    var state = { _terminalCards: {} };
    var terminal = { role: 'tool', tool_name: 'run_terminal', result: { taskId: 'server', status: 'running' } };
    var chat = { convId: 'parent', conversation: { messages: [terminal] }, S: state };
    for (var type of ['subagent_completed', 'subagent_failed', 'subagent_stopped']) {
      ce.handleEvent(chat, { type, agentId: 'worker', runId: 'run', result: { output: 'result' } }, state);
    }
    ce.handleEvent(chat, { type: 'terminal_exit', terminalId: 'server', exitCode: 0, runId: 'run' }, state);
    at.equal(terminal.result.status, 'completed');
    at.equal(chat.conversation.messages.length, 1, 'No duplicate synthetic child row');
    at.equal(saves, 0, 'Host lifecycle callbacks must never echo the transcript');
    ce.handleEvent(chat, { type: 'subagent_stopped', agentId: 'legacy' }, state);
    at.equal(saves, 1, 'Legacy sessions still persist through the view');
  } finally {
    globalThis.window = before;
  }
}
ts.test('host child and terminal status updates avoid stale transcript writes', checkLifecycleEvents);
