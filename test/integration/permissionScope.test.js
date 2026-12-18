// ==========================================
// EXACT PERMISSION GRANTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pm from '../../src/extension/tools/permissions.js';

async function checkScope() {
  var args = { command: 'node -v', cwd: 'a' };
  var pending = pm.requestPermission('run_terminal', args, 'one', null, 'parent');
  args.command = 'changed';
  at.equal(pm.resolvePermission('one', true, { always: true }, 'parent'), true);
  at.equal(await pending, true);
  var exact = { cwd: 'a', command: 'node -v' };
  at.equal(pm.getRequestDecision('run_terminal', exact, 'parent'), 'allow');
  at.equal(pm.getRequestDecision('run_terminal', args, 'parent'), null);
  at.equal(pm.getRequestDecision('run_terminal', exact, 'child', 'parent'), null);
  pm.clearAlwaysDecision('run_terminal', 'parent');
  at.equal(pm.getRequestDecision('run_terminal', exact, 'parent'), null);
  pm.setAlwaysDecision('run_terminal', 'deny', 'parent');
  at.equal(pm.getRequestDecision('run_terminal', args, 'child', 'parent'), 'deny');
  pm.resetChatDecisions('parent');
}
ts.test('approval captures original arguments and stays in its own chat', checkScope);
