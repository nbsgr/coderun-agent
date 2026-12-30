// ==========================================
// FALLBACK TERMINAL OUTPUT, OWNERSHIP AND CLEANUP
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pt from '../../src/extension/manager/terminal/processTerminal.js';
import * as br from '../../src/extension/manager/terminal/backgroundRunner.js';
import * as ss from '../../src/extension/manager/terminal/sessionStore.js';
import * as tc from '../../src/extension/manager/terminal/terminalControls.js';
import * as hr from '../../src/UI/manager/tools/historyStatusReconciler.js';
import * as cx from '../../src/UI/manager/chats/chatContextState.js';

function preserveOutcomes() {
  for (var status of ['denied', 'timeout', 'unknown', 'max_iterations']) at.equal(cx.isTerminalCardStatus(status), true);
  at.equal(cx.isTerminalCardStatus('running'), false);
}

function terminalHistory() {
  var run = { background: true, success: true, task_id: 'one', status: 'running', outcomeStatus: 'succeeded' };
  var stop = { role: 'tool', tool_name: 'stop_terminal', args: { task_id: 'two' }, result: { success: true } };
  function resolve() {
    return hr.resolveHistoryToolStatus([{}, stop], 0, 'run_terminal', {}, run, true);
  }
  at.equal(resolve(), 'running');
  stop.args.task_id = 'one';
  stop.result.success = false;
  run.status = 'waiting_for_input';
  at.equal(resolve(), 'waiting');
  stop.result.success = true;
  at.equal(resolve(), 'stopped');
  run.status = 'completed';
  at.equal(resolve(), 'success');
}

ts.test('later iterations preserve settled tool outcomes', preserveOutcomes);
ts.test('only successful matching stops settle active terminal history', terminalHistory);

function views() {
  var session = { id: 'test' };
  var terminals = [];
  var writes = [];
  var stops = 0;
  function interrupt() {
    stops++;
  }
  function fire(text) {
    writes.push(text);
  }
  function noop() {}
  function Emitter() {
    return { event: noop, fire, dispose: noop };
  }
  function createTerminal(options) {
    terminals.push(options.pty);
    return { show: noop, dispose: options.pty.close };
  }
  var api = { EventEmitter: Emitter, window: { createTerminal } };
  var first = pt.start(session, true, 'one', 'serve', 'workspace', interrupt, api);
  first.write('early\n');
  at.equal(writes.length, 0);
  terminals[0].open();
  at.match(writes[0], /serve\r\nearly/);
  var second = pt.start(session, true, 'two', 'serve2', 'workspace', interrupt, api);
  at.equal(terminals.length, 2);
  first.write('GET /demo.html 200\n');
  at.match(writes.at(-1), /GET .*200/);
  terminals[0].handleInput('\x03');
  first.finish(130);
  terminals[0].handleInput('\x03');
  at.equal(stops, 1);
  at.match(writes.at(-1), /Exit 130/);
  var next = pt.start(session, true, 'three', 'reuse', 'workspace', interrupt, api);
  first.write('late');
  at.equal(terminals.length, 2);
  at.match(writes.at(-1), /reuse/);
  next.finish(0);
  second.finish(0);
  pt.dispose(session);
  at.equal(session.outputViews.size, 0);
}

async function ownership() {
  var sess = ss.getSession('terminal-owner');
  var count = 0;
  function executeCommand() {
    count++;
    return { read };
  }
  function read() {
    throw new Error('tracking failed');
  }
  function sendText() {
    at.fail('Unexpected input to an idle shell');
  }
  try {
    var bgTerminal = { shellIntegration: { executeCommand }, sendText };
    await at.rejects(br.runBackgroundExecution({ sess, bgTerminal, command: 'echo test', shellName: 'bash', startedAt: Date.now() }), /submitted/);
    at.equal(count, 1);
    sess.activeBackgroundExecId = 'child';
    sess.backgroundTerminal = bgTerminal;
    sess.backgroundTasks.child = { childProcess: {}, status: 'running' };
    at.equal((await tc.sendTerminalInput('text', sess.id, true, true)).success, false);
  } finally {
    sess.backgroundTasks = {};
    sess.backgroundTerminal = null;
    ss.removeSession(sess.id);
  }
}

ts.test('output views buffer early writes and isolate concurrent jobs and late events', views);
ts.test('a dispatched shell command cannot be replayed after a tracking error', ownership);

async function launchCancellation() {
  var sess = ss.getSession('delayed-shell');
  try {
    var main = ss.awaitIntegration(sess, false, Promise.resolve({}));
    var background = ss.awaitIntegration(sess, true, Promise.resolve({}));
    var stop = await tc.stopTerminal(sess.id, 'foreground');
    at.equal(stop.success, true);
    at.equal((await main).cancelled, true);
    at.equal((await background).cancelled, false);
    at.equal(sess.launches.size, 0);
    var reset = ss.awaitIntegration(sess, true, Promise.resolve({}));
    tc.resetTerminal(sess.id);
    at.equal((await reset).cancelled, true);
  } finally {
    ss.removeSession(sess.id);
  }
}

async function isolatedState() {
  var sess = ss.getSession('multiple-commands');
  try {
    sess.backgroundTasks.one = { id: 'one', command: 'serve', cwd: 'first', stdout: '', stderr: 'GET /', status: 'running' };
    sess.lastBackgroundExecution = { taskId: 'two', command: 'other', stdout: 'unrelated', url: 'http://localhost:1111', cwd: 'second' };
    sess.lastBackgroundOutput = 'mixed';
    var state = await tc.getTerminalState(sess.id, { background: true });
    at.equal(state.taskId, 'one');
    at.equal(state.command, 'serve');
    at.equal(state.stdout, '');
    at.equal(state.stderr, 'GET /');
    at.equal(state.cwd, 'first');
    at.equal(state.url, null);
  } finally {
    ss.removeSession(sess.id);
  }
}

ts.test('stop and reset cancel only matching pending shell launches', launchCancellation);
ts.test('a running server keeps its command and output after another task exits', isolatedState);
