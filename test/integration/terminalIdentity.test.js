// ==========================================
// VERIFY EXIT ROUTING WITH INCOMPLETE HISTORY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as th from '../../src/extension/manager/terminal/terminalHistoryUpdater.js';

function checkRouting() {
  var rows = [];
  for (var id of ['abc', null, null]) {
    rows.push({ role: 'tool', tool_name: 'run_terminal', result: { task_id: id, status: 'running', background: true } });
  }
  var session = { immutableUiMessages: rows };
  at.ok(th.reconcileTerminalMessageStatus(session, { taskId: 'abc', exitCode: 1, background: true }));
  at.equal(rows[0].result.status, 'failed');
  at.equal(rows[2].result.status, 'running');
  at.equal(th.reconcileTerminalMessageStatus(session, { taskId: 'other', exitCode: 0 }), false);
  at.equal(th.reconcileTerminalMessageStatus(session, { exitCode: 0 }), false);
}
ts.test('terminal exits never settle unrelated or ambiguous tasks', checkRouting);
