import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as host from '../../src/extension/controller/permissions/permissionController.js';
import * as modes from '../../src/extension/tools/permissionModes.js';
import * as runner from '../../src/extension/manager/chats/chatAgentRunner.js';
import * as child from '../../src/extension/agents/subagents/subagentManager.js';
import * as gate from '../fixtures/subagents/createGate.js';
import * as ui from '../../src/UI/manager/permissions/composerPermissions.js';
import * as cards from '../../src/UI/manager/permissions/permissionCardRenderer.js';

async function hostLifecycle() {
  var id = 'lock-preflight';
  var updates = [];
  function postMessage(message) {
    updates.push(message);
  }
  var webview = { postMessage };
  var message = { conversationId: id, message: 'test', provider: 'ollama', permissionMode: 'autoRead' };
  modes.setPermissionMode(id, 'autoRead');
  var pending = runner.startChatSession(message, webview, {});
  at.equal(modes.isModeLocked(id), true);
  host.handlePermissionMode({ conversationId: id, mode: 'fullAccess', confirmed: true }, webview);
  at.equal(updates.at(-1).mode, 'autoRead');
  at.equal(updates.at(-1).locked, true);
  at.equal(modes.setPermissionMode('other-session', 'autoEdit'), true);
  await pending;
  at.equal(updates.at(-1).locked, false);
  at.equal(modes.setPermissionMode(id, 'askFirst'), true);
  await runner.startChatSession({ ...message, permissionMode: 'fullAccess' }, webview, {});
  at.match(updates.at(-1).event.error, /permissions changed/i);
  at.equal(modes.getPermissionMode(id), 'askFirst');
}

async function backgroundLock() {
  var id = 'permissions-background';
  var started = gate.createGate();
  var finish = gate.createGate();
  async function agentRunner() {
    started.resolve();
    await finish.promise;
    return { done: true };
  }
  modes.setPermissionMode(id, 'fullAccess');
  var release = modes.reserveMode(id);
  try {
    var record = child.spawnSubagent({ task: 'Review', execution: 'background' }, { sessionId: id, agentRunner });
    await started.promise;
    release();
    release();
    at.equal(modes.setPermissionMode(id, 'askFirst'), false);
    at.equal(modes.setPermissionMode(record.sessionId, 'autoRead'), false);
    at.equal(modes.toolPolicy(record.sessionId, 'mcp__fixture__tool', {}), 'allow');
    var replacement = modes.reserveMode(id);
    finish.resolve();
    await record.promise;
    at.equal(modes.isModeLocked(id), true);
    replacement();
    at.equal(modes.setPermissionMode(id, 'autoEdit'), true);
    var cancel = modes.reserveMode(id);
    var stopped = child.spawnSubagent({ task: 'Stop', execution: 'async' }, { sessionId: id, agentRunner });
    cancel();
    child.stopSubagent(stopped.sessionId, id);
    await stopped.promise;
    at.equal(modes.isModeLocked(id), false);
  } finally {
    release();
    finish.resolve();
    child.disposeSubagents(id);
  }
}

function pickerLifecycle() {
  var saved = globalThis.window;
  var handlers = {};
  var sent = [];
  var controls = {};
  var buttons = [];
  function setAttribute(key, value) {
    this[key] = value;
  }
  function querySelector(key) {
    if (key === '.cr-mode') return picker;
    if (!controls[key]) {
      controls[key] = { setAttribute };
      if (key.startsWith('[data-mode')) buttons.push(controls[key]);
    }
    return controls[key];
  }
  function querySelectorAll() {
    return buttons;
  }
  function addEventListener(name, handler) {
    handlers[name] = handler;
  }
  function postMessage(message) {
    sent.push(message);
  }
  var picker = { querySelector, querySelectorAll, addEventListener, dataset: {} };
  var chat = { S: {}, container: { querySelector }, convId: 'picker' };
  globalThis.window = { VSCODE_API: { postMessage } };
  try {
    ui.mountPermissionPicker(chat);
    ui.showPermissionMode(chat, 'autoRead', false);
    at.equal(controls['.cr-mode-label'].textContent, 'Auto Read');
    picker.open = true;
    chat.S.isStreaming = true;
    ui.syncPermissionLock(chat);
    at.equal(picker.open, false);
    var prevented = false;
    function preventDefault() {
      prevented = true;
    }
    handlers.click({ preventDefault });
    at.equal(prevented, true);
    at.equal(sent.length, 1);
    chat.S.isStreaming = false;
    ui.showPermissionMode(chat, 'autoRead', true);
    for (var button of buttons) at.equal(button.disabled, true);
    ui.showPermissionMode(chat, 'autoRead', false);
    at.equal(controls.summary['aria-disabled'], 'false');
    for (var enabled of buttons) at.equal(enabled.disabled, false);
  } finally {
    globalThis.window = saved;
  }
}

function resolvedHeading() {
  var heading = { textContent: 'Permission Required' };
  function closest() {
    return { querySelector: title };
  }
  function title() {
    return heading;
  }
  function querySelector() {
    return actions;
  }
  var actions = { closest, querySelector };
  cards.settlePendingPermissionById({ msgList: { querySelector } }, 'test', 'Allowed');
  at.equal(heading.textContent, 'Permission decision');
}

ts.test('Host locks before asynchronous preflight, rejects stale sends and releases after failure', hostLifecycle);
ts.test('Overlapping runs and cancelled or background children retain their original chat mode', backgroundLock);
ts.test('Picker closes immediately on send and stays locked until the host finishes', pickerLifecycle);
ts.test('Resolved cards remove the pending permission heading', resolvedHeading);
