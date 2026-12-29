import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as keys from '../../src/UI/manager/shortcuts/shortcutsRegistry.js';

function checkAllowHint() {
  var original = globalThis.document;
  var previous = keys.getShortcutStateSnapshot();
  var badge;
  var title;
  function querySelectorAll(selector) {
    return selector.includes('[data-action="allow"]') ? [button] : [];
  }
  function querySelector() {
    return badge;
  }
  function getAttribute() {
    return 'Allow this call';
  }
  function setAttribute(name, value) {
    if (name === 'title') title = value;
    else this[name] = value;
  }
  function remove() {
    badge = null;
  }
  function createElement() {
    return { setAttribute, remove };
  }
  function appendChild(node) {
    at.ok(!badge);
    badge = node;
  }
  var button = { dataset: {}, querySelector, getAttribute, setAttribute, appendChild };
  try {
    globalThis.document = { querySelectorAll, createElement };
    keys.applyServerState({
      bindings: { 'perm.allow': { bare: 'Enter' } },
      prefs: { allowBarePermissionKeys: true, showShortcutHints: true }
    }, false);
    at.equal(badge.textContent, '↵');
    at.equal(badge['aria-label'], 'Enter');
    at.match(title, /Enter/);
    keys.applyServerState({ bindings: { 'perm.allow': { bare: 'Y', chord: 'Enter' } } }, false);
    at.equal(badge.textContent, '↵');
    keys.applyServerState({ bindings: { 'perm.allow': { bare: 'Y' } } }, false);
    at.equal(badge.textContent, 'Y');
    keys.applyServerState({ prefs: { showShortcutHints: false } }, false);
    at.equal(badge, null);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
    keys.applyServerState(previous, false);
  }
}

ts.test('Allow shows the saved Enter key as a single accessible icon and refreshes on changes', checkAllowHint);
