import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as host from '../../src/extension/manager/keybindingsManager.js';
import * as keys from '../../src/UI/manager/shortcuts/shortcutsRegistry.js';
import * as ui from '../../src/UI/controller/shortcuts/shortcutsController.js';
import * as chat from '../../src/UI/manager/chats/chatStreamEngine.js';

function checkMigration() {
  var defaults = host.buildDefaultBindings();
  at.equal(defaults['perm.allow'].bare, 'Enter');
  at.equal(keys.getShortcutStateSnapshot().bindings['perm.allow'].bare, 'Enter');
  var old = { 'perm.allow': { chord: 'Alt+Shift+Y', bare: 'Y' } };
  at.equal(host.migrateLegacyBindings(old, 3)['perm.allow'].bare, 'Enter');
  at.deepEqual(host.migrateLegacyBindings(old, 4), old);
  for (var bare of ['K', '']) {
    var custom = { 'perm.allow': { chord: 'Alt+Shift+Y', bare } };
    at.deepEqual(host.migrateLegacyBindings(custom, 3), custom);
  }
  old['perm.deny'] = { chord: 'Alt+N', bare: 'Enter' };
  at.deepEqual(host.migrateLegacyBindings(old, 3), old);
}

function checkKeys() {
  var previous = globalThis.document;
  var clicks = 0;
  var sends = 0;
  var waiting = false;
  var question = false;
  function click() { clicks++; }
  function send() { sends++; }
  function preventDefault() { this.defaultPrevented = true; }
  function closest() { return this; }
  function findNone() { return null; }
  function querySelector(selector) {
    if (selector === '.cr-question-banner' && question) return { querySelector: findNone };
    if (selector === '.cr-agent-controls-panel') return {};
    if (selector.includes(':disabled') && waiting) return {};
    return null;
  }
  function querySelectorAll(selector) {
    return selector.includes('data-action="allow"') ? [{ click }] : [];
  }
  function press(options) {
    var event = Object.assign({ key: 'Enter', target: { tagName: 'BODY' }, preventDefault }, options);
    ui.handleGlobalKeyDown(event);
    if (event.target.tagName === 'TEXTAREA') chat.handleInputKeyDown(send, event);
  }
  try {
    globalThis.document = { querySelector, querySelectorAll };
    press({ key: 'y' });
    press({ repeat: true });
    press({ isComposing: true });
    press({ target: { tagName: 'BUTTON', closest } });
    press({ target: { tagName: 'SUMMARY', closest } });
    question = true;
    press();
    question = false;
    waiting = true;
    press();
    waiting = false;
    var target = { tagName: 'TEXTAREA', closest };
    press({ target, shiftKey: true });
    press({ target, isComposing: true });
    press({ target, keyCode: 229 });
    press({ target, repeat: true });
    press({ target, defaultPrevented: true });
    at.equal(sends, 0);
    press({ target });
    at.equal(sends, 1);
    at.equal(clicks, 0);
    press();
    at.equal(clicks, 1);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

ts.test('Enter replaces only the old default Allow shortcut without stealing another binding', checkMigration);
ts.test('Enter respects focus, question priority, pending receipts, repeats and IME composition', checkKeys);
