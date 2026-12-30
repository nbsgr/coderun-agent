// ==========================================
// DISPLAY CHILD PROCESS OUTPUT WITHOUT EXECUTING THE COMMAND AGAIN
// ==========================================
import * as vs from 'vscode';
import * as ob from './outputBuffer.js';

function createView(session, name, api) {
  var emitter = new api.EventEmitter();
  var waiting = '';
  var opened = false;
  var closed = false;
  var view = { name, write, dispose, owner: null };

  function write(value) {
    if (closed || !value) return;
    var text = String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\n/g, '\r\n');
    if (!opened) waiting = ob.appendCappedOutput(waiting, text);
    else emitter.fire(text);
  }

  function open() {
    if (closed) return;
    opened = true;
    if (waiting) emitter.fire(waiting);
    waiting = '';
  }

  function close() {
    if (closed) return;
    closed = true;
    waiting = '';
    session.outputViews.delete(view);
    emitter.dispose();
  }

  function dispose() {
    close();
    view.terminal?.dispose();
  }

  function handleInput(data) {
    if (data === '\x03') view.interrupt?.();
  }

  try {
    view.terminal = api.window.createTerminal({ name, pty: { onDidWrite: emitter.event, open, close, handleInput } });
    session.outputViews.add(view);
    return view;
  } catch (error) {
    close();
    throw error;
  }
}

export function start(session, background, taskId, command, cwd, interrupt, api = vs) {
  if (!api.EventEmitter || !api.window?.createTerminal) return;
  session.outputViews ||= new Set();
  var label = background ? 'CodeRun(BG)' : 'CodeRun(main)';
  var name = label + ' Output (' + session.id + ')';
  var view;
  for (var candidate of session.outputViews) {
    if (candidate.background === background && !candidate.owner) {
      view = candidate;
      break;
    }
  }
  try {
    if (!view) view = createView(session, name, api);
    view.background = background;
    view.owner = taskId;
    view.interrupt = interrupt;
    view.terminal.show(true);
    view.write('\n[' + taskId + '] ' + (cwd || '') + '\n> ' + command + '\n');
  } catch (error) {
    view?.dispose();
    console.debug('[TERMINAL] Output view unavailable:', error.message);
    return;
  }

  function write(text) {
    if (view.owner === taskId) view.write(text);
  }

  function finish(code) {
    if (view.owner !== taskId) return;
    write('\n[' + taskId + '] Exit ' + (code ?? 'unknown') + '\n');
    view.owner = null;
    view.interrupt = null;
  }

  return { write, finish, name: view.name };
}

export function dispose(session) {
  for (var view of session.outputViews || []) view.dispose();
}
