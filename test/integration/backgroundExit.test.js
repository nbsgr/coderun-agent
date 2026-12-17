// ==========================================
// CHECK EARLY BACKGROUND SHELL EXITS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as br from '../../src/extension/manager/terminal/backgroundRunner.js';

async function checkExit() {
  var code;
  function executeCommand() {
    return { read, exitCode: code };
  }
  function read() {
    return ['finished'];
  }
  var bgTerminal = { name: 'fixture', shellIntegration: { executeCommand } };
  for (code of [undefined, 1, 0]) {
    var sess = { backgroundTasks: {}, lastBackgroundOutput: '' };
    var result = await br.runBackgroundExecution({ sess, command: 'fixture', bgTerminal, shellName: 'powershell', startedAt: Date.now() });
    at.equal(result.status, code == null ? 'unknown' : (code === 0 ? 'completed' : 'failed'));
    at.equal(result.success, code === 0);
    at.equal(sess.lastBackgroundExecution.exitCode, code ?? null);
    at.equal(sess.lastBackgroundActive, false);
  }
}
ts.test('early background exits preserve failure, unknown and success', checkExit);
