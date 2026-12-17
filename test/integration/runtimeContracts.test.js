// ==========================================
// CHECK HOST AND WEBVIEW RUNTIME CONTRACTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ss from '../../src/extension/manager/terminal/sessionStore.js';
import * as tc from '../../src/UI/manager/tools/terminalCardRenderer.js';
import * as cf from '../../src/extension/agents/config/config.js';
import * as ms from '../../src/UI/manager/models/modelSelector.js';
import * as cb from '../../src/UI/manager/chats/chatBubbles.js';
import * as cd from '../../src/extension/manager/browser/cdpDomOperations.js';
import * as cs from '../../src/extension/manager/browser/cdpState.js';

async function checkContracts() {
  for (var handler of [cf.invalidateCache, ms.checkHealth, cb.handleWelcomeAction]) at.equal(typeof handler, 'function');
  var execution = {};
  ss.recordShellExecutionEnd(execution);
  at.equal(await ss.resolveExecutionExitCode(execution), null);
  at.equal(tc.determineExecStatus(null, 12, {}), 'unknown');
  at.equal(tc.determineExecStatus(0, 12, {}), 'success');
  at.equal(tc.determineExecStatus(1, 12, {}), 'error');
}

async function checkSelection() {
  var state = cs.getCdpState();
  var page = { id: 'fixture', nextCmdId: 0, pendingCmds: {}, ws: { readyState: 1, send } };
  function send(payload) {
    var command = JSON.parse(payload);
    at.equal(command.method, 'Runtime.evaluate');
    at.match(command.params.expression, /runCdpSelect/);
    var pending = page.pendingCmds[command.id];
    clearTimeout(pending.timer);
    pending.resolve({ result: { value: JSON.stringify({ ok: true, value: 'choice' }) } });
  }
  state.pages.fixture = page;
  try {
    var result = await cd.evaluateCode('return await page.selectOption("select", "choice");', page.id);
    at.equal(result.evalResult[0], 'choice');
    at.equal(page.nextCmdId, 1);
  } finally {
    delete state.pages.fixture;
  }
}
ts.test('unknown shell exits and dashboard callback contracts', checkContracts);
ts.test('CDP dropdown uses the selected page and returns verified values', checkSelection);
