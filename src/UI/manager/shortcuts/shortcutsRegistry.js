// shortcuts-manager.js (UI manager tier)
// Manages keyboard shortcut state, combo normalization, conflict detection, persistence, and UI <kbd> hints.
// Pure module functions, traditional function declarations only.

import { vscode } from '../../controller/vscode-api.js';

var LOCAL_STORAGE_KEY = 'coderun_keybindings';
var SHORTCUTS_SCHEMA_VERSION = 4;

var LEGACY_DEFAULT_MIGRATIONS = [
  // v1 -> v2 migrations
  { id: 'diff.acceptAll', from: 'Alt+Shift+A', to: 'Alt+A' },
  { id: 'diff.rejectAll', from: 'Alt+Shift+R', to: 'Alt+Shift+X' },
  { id: 'chat.toggleUsageInfo', from: 'Alt+T', to: 'Alt+U' },
  { id: 'nav.newChat', from: 'Mod+L', to: 'Mod+Alt+N' },
  { id: 'nav.toggleSidebar', from: 'Alt+S', to: 'Alt+B' },
  { id: 'nav.panelChat', from: 'Alt+Shift+1', to: 'Mod+Alt+1' },
  { id: 'nav.panelSettings', from: 'Alt+Shift+2', to: 'Mod+Alt+2' },
  { id: 'nav.panelRules', from: 'Alt+Shift+3', to: 'Mod+Alt+3' },
  { id: 'nav.panelMcp', from: 'Alt+Shift+4', to: 'Mod+Alt+4' },
  { id: 'nav.panelSubagents', from: 'Alt+Shift+5', to: 'Mod+Alt+5' },
  { id: 'nav.panelShortcuts', from: 'Alt+Shift+6', to: 'Mod+Alt+6' },
  { id: 'nav.refreshModels', from: 'Alt+R', to: 'Mod+Alt+R' },
  // v2 -> v3 migrations (avoid Windows AltGr Ctrl+Alt and Electron menu/screen-reader Alt+<letter>)
  { id: 'perm.allow', from: 'Alt+Y', to: 'Alt+Shift+Y' },
  { id: 'perm.deny', from: 'Alt+N', to: 'Alt+Shift+D' },
  { id: 'perm.alwaysAllow', from: 'Alt+Shift+Y', to: 'Alt+Shift+L' },
  { id: 'perm.alwaysDeny', from: 'Alt+Shift+N', to: 'Alt+Shift+S' },
  { id: 'diff.acceptAll', from: 'Alt+A', to: 'Alt+Shift+E' },
  { id: 'diff.rejectAll', from: 'Alt+Shift+X', to: 'Alt+Shift+J' },
  { id: 'diff.openFull', from: 'Alt+O', to: 'Alt+Shift+V' },
  { id: 'question.focusInput', from: 'Alt+Q', to: 'Alt+Shift+Q' },
  { id: 'chat.toggleDictation', from: 'Alt+M', to: 'Alt+Shift+M' },
  { id: 'chat.attachImage', from: 'Alt+I', to: 'Alt+Shift+T' },
  { id: 'chat.clearAttachment', from: 'Alt+X', to: 'Alt+Shift+X' },
  { id: 'chat.toggleUsageInfo', from: 'Alt+U', to: 'Alt+Shift+U' },
  { id: 'chat.compact', from: 'Alt+K', to: 'Alt+Shift+K' },
  { id: 'chat.focusInput', from: 'Alt+C', to: 'Alt+Shift+C' },
  { id: 'nav.newChat', from: 'Mod+Alt+N', to: 'Alt+Shift+N' },
  { id: 'nav.toggleSidebar', from: 'Alt+B', to: 'Alt+Shift+B' },
  { id: 'nav.panelChat', from: 'Mod+Alt+1', to: 'Ctrl+Shift+1' },
  { id: 'nav.panelSettings', from: 'Mod+Alt+2', to: 'Ctrl+Shift+2' },
  { id: 'nav.panelRules', from: 'Mod+Alt+3', to: 'Ctrl+Shift+3' },
  { id: 'nav.panelMcp', from: 'Mod+Alt+4', to: 'Ctrl+Shift+4' },
  { id: 'nav.panelSubagents', from: 'Mod+Alt+5', to: 'Ctrl+Shift+5' },
  { id: 'nav.panelShortcuts', from: 'Mod+Alt+6', to: 'Ctrl+Shift+6' },
  { id: 'nav.prevSubView', from: 'Alt+[', to: 'Alt+Shift+[' },
  { id: 'nav.nextSubView', from: 'Alt+]', to: 'Alt+Shift+]' },
  { id: 'nav.openModelPicker', from: 'Alt+P', to: 'Alt+Shift+P' },
  { id: 'nav.refreshModels', from: 'Mod+Alt+R', to: 'Alt+Shift+G' }
];

var FALLBACK_CATALOG = [
  { id: 'perm.allow', category: 'permissions', scope: 'permission', label: 'Allow Tool Call', description: 'Approve the active pending permission request once', defaultChord: 'Alt+Shift+Y', defaultBare: 'Enter' },
  { id: 'perm.deny', category: 'permissions', scope: 'permission', label: 'Deny Tool Call', description: 'Deny the active pending permission request once', defaultChord: 'Alt+Shift+D', defaultBare: 'N' },
  { id: 'perm.alwaysAllow', category: 'permissions', scope: 'permission', label: 'Always Allow Tool', description: 'Allow this tool with identical arguments in this chat', defaultChord: 'Alt+Shift+L', defaultBare: 'A' },
  { id: 'perm.alwaysDeny', category: 'permissions', scope: 'permission', label: 'Always Deny Tool', description: 'Deny and remember block for this tool in the active session', defaultChord: 'Alt+Shift+S', defaultBare: 'D' },
  { id: 'diff.acceptAll', category: 'permissions', scope: 'diff', label: 'Accept Pending Diff(s)', description: 'Accept all queued pending file changes (or active diff)', defaultChord: 'Alt+Shift+E', defaultBare: 'Shift+Y' },
  { id: 'diff.rejectAll', category: 'permissions', scope: 'diff', label: 'Reject Pending Diff(s)', description: 'Reject all queued pending file changes (or active diff)', defaultChord: 'Alt+Shift+J', defaultBare: 'Shift+N' },
  { id: 'diff.openFull', category: 'permissions', scope: 'diff', label: 'Open Full Diff Editor', description: 'Open the first pending diff in the native VS Code diff viewer', defaultChord: 'Alt+Shift+V', defaultBare: 'O' },
  { id: 'question.prevOption', category: 'questions', scope: 'question', label: 'Previous Question Option', description: 'Highlight previous option in the clarification banner', defaultChord: 'ArrowUp', defaultBare: 'ArrowUp' },
  { id: 'question.nextOption', category: 'questions', scope: 'question', label: 'Next Question Option', description: 'Highlight next option in the clarification banner', defaultChord: 'ArrowDown', defaultBare: 'ArrowDown' },
  { id: 'question.focusInput', category: 'questions', scope: 'question', label: 'Focus Custom Answer Input', description: 'Focus the custom write-in box inside the question banner', defaultChord: 'Alt+Shift+Q', defaultBare: 'C' },
  { id: 'chat.stopStream', category: 'composer', scope: 'global', label: 'Stop Generation / Close Popup', description: 'Close active overlay or abort streaming response', defaultChord: 'Escape', defaultBare: '' },
  { id: 'chat.toggleDictation', category: 'composer', scope: 'global', label: 'Toggle Voice Dictation', description: 'Start or stop on-device microphone voice input', defaultChord: 'Alt+Shift+M', defaultBare: '' },
  { id: 'chat.attachImage', category: 'composer', scope: 'global', label: 'Attach Image', description: 'Open image attachment picker in chat composer', defaultChord: 'Alt+Shift+T', defaultBare: '' },
  { id: 'chat.clearAttachment', category: 'composer', scope: 'global', label: 'Clear Attached Image', description: 'Remove staged image preview from chat composer', defaultChord: 'Alt+Shift+X', defaultBare: '' },
  { id: 'chat.toggleUsageInfo', category: 'composer', scope: 'global', label: 'Toggle Session Token Info', description: 'Open or close the context window & token stats popover', defaultChord: 'Alt+Shift+U', defaultBare: '' },
  { id: 'chat.compact', category: 'composer', scope: 'global', label: 'Compact Conversation', description: 'Run deterministic 0ms conversation compaction', defaultChord: 'Alt+Shift+K', defaultBare: '' },
  { id: 'chat.focusInput', category: 'composer', scope: 'global', label: 'Focus Chat Input', description: 'Switch to Chat panel and focus the message composer', defaultChord: 'Alt+Shift+C', defaultBare: '' },
  { id: 'nav.newChat', category: 'navigation', scope: 'global', label: 'New Chat', description: 'Start a new conversation thread', defaultChord: 'Alt+Shift+N', defaultBare: '' },
  { id: 'nav.toggleSidebar', category: 'navigation', scope: 'global', label: 'Toggle Chats Sidebar', description: 'Show or collapse the conversation history sidebar', defaultChord: 'Alt+Shift+B', defaultBare: '' },
  { id: 'nav.panelChat', category: 'navigation', scope: 'global', label: 'Switch to Chat Panel', description: 'Activate the Chat view from anywhere in CodeRun', defaultChord: 'Ctrl+Shift+1', defaultBare: '' },
  { id: 'nav.panelSettings', category: 'navigation', scope: 'global', label: 'Switch to Settings Panel', description: 'Open provider and agent settings from the rail', defaultChord: 'Ctrl+Shift+2', defaultBare: '' },
  { id: 'nav.panelRules', category: 'navigation', scope: 'global', label: 'Switch to Rules Panel', description: 'Open global and workspace agent rules editor', defaultChord: 'Ctrl+Shift+3', defaultBare: '' },
  { id: 'nav.panelMcp', category: 'navigation', scope: 'global', label: 'Switch to MCP Panel', description: 'Open MCP servers and built-in tools configuration', defaultChord: 'Ctrl+Shift+4', defaultBare: '' },
  { id: 'nav.panelSubagents', category: 'navigation', scope: 'global', label: 'Switch to Subagent Settings', description: 'Open subagent model and concurrency settings', defaultChord: 'Ctrl+Shift+5', defaultBare: '' },
  { id: 'nav.panelShortcuts', category: 'navigation', scope: 'global', label: 'Switch to Keyboard Shortcuts', description: 'Open this Keyboard Shortcuts customization panel', defaultChord: 'Ctrl+Shift+6', defaultBare: '' },
  { id: 'nav.prevSubView', category: 'navigation', scope: 'global', label: 'Previous Chat Sub-View', description: 'Cycle backward across A-Chats, A-Traces, Subagents, and Sub-Traces', defaultChord: 'Alt+Shift+[', defaultBare: '' },
  { id: 'nav.nextSubView', category: 'navigation', scope: 'global', label: 'Next Chat Sub-View', description: 'Cycle forward across A-Chats, A-Traces, Subagents, and Sub-Traces', defaultChord: 'Alt+Shift+]', defaultBare: '' },
  { id: 'nav.openModelPicker', category: 'navigation', scope: 'global', label: 'Open Model Selector', description: 'Open and focus the searchable model combobox', defaultChord: 'Alt+Shift+P', defaultBare: '' },
  { id: 'nav.refreshModels', category: 'navigation', scope: 'global', label: 'Refresh Models List', description: 'Re-fetch available models from the active provider', defaultChord: 'Alt+Shift+G', defaultBare: '' }
];

var state = {
  catalog: FALLBACK_CATALOG.slice(),
  defaults: buildDefaultsFromCatalog(FALLBACK_CATALOG),
  bindings: buildDefaultsFromCatalog(FALLBACK_CATALOG),
  prefs: {
    allowBarePermissionKeys: true,
    showShortcutHints: true
  },
  listeners: []
};

loadFromLocalStorageFallback();

function buildDefaultsFromCatalog(catalogList) {
  var map = {};
  for (var i = 0; i < catalogList.length; i++) {
    var item = catalogList[i];
    map[item.id] = {
      chord: item.defaultChord || '',
      bare: item.defaultBare || ''
    };
  }
  return map;
}

export function isMacPlatform() {
  if (typeof navigator !== 'undefined' && navigator.platform) {
    return /mac|iphone|ipad|ipod/i.test(navigator.platform);
  }
  return false;
}

var CODE_KEY_MAP = {
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Slash: '/',
  Period: '.',
  Comma: ',',
  Semicolon: ';',
  Quote: "'",
  Minus: '-',
  Equal: '=',
  Backquote: '`'
};

function normalizeKeyName(rawKey, code) {
  if (!rawKey && !code) return '';
  if (rawKey === ' ' || rawKey === 'Spacebar') return 'Space';
  var low = String(rawKey || '').toLowerCase();
  if (low === 'esc' || low === 'escape') return 'Escape';
  if (low === 'enter' || low === 'return') return 'Enter';
  if (low === 'arrowup' || low === 'up') return 'ArrowUp';
  if (low === 'arrowdown' || low === 'down') return 'ArrowDown';
  if (low === 'arrowleft' || low === 'left') return 'ArrowLeft';
  if (low === 'arrowright' || low === 'right') return 'ArrowRight';
  if (low === 'backspace') return 'Backspace';
  if (low === 'delete' || low === 'del') return 'Delete';
  if (low === 'tab') return 'Tab';
  if (low === 'control' || low === 'shift' || low === 'alt' || low === 'meta') return '';
  if (code && /^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  // Recover ASCII letter/symbol from physical evt.code when Alt/Option produces dead or Unicode chars (e.g. macOS π, ß, Dead)
  if (code && /^Key([A-Z])$/.test(code) && (low === 'dead' || !/^[a-z]$/i.test(String(rawKey || '')))) {
    return code.slice(3);
  }
  if (code && CODE_KEY_MAP[code] && (low === 'dead' || !/^[a-z0-9\[\]\\\/\.,;'\-=`]$/i.test(String(rawKey || '')))) {
    return CODE_KEY_MAP[code];
  }
  if (/^f([1-9]|1[0-2])$/i.test(String(rawKey || ''))) return String(rawKey).toUpperCase();
  if (rawKey && rawKey.length === 1) return rawKey.toUpperCase();
  if (!rawKey) return '';
  return rawKey.charAt(0).toUpperCase() + rawKey.slice(1);
}

export function normalizeComboString(comboStr) {
  if (!comboStr) return '';
  var raw = String(comboStr).trim();
  var mainKey = '';
  var partsSource = raw;
  if (raw === '+') {
    mainKey = '+';
    partsSource = '';
  } else if (/\+\+$/.test(raw)) {
    mainKey = '+';
    partsSource = raw.slice(0, -2);
  }
  var parts = partsSource ? partsSource.split('+') : [];
  var hasMod = false;
  var hasCtrl = false;
  var hasAlt = false;
  var hasShift = false;
  var hasMeta = false;

  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (!p) continue;
    var low = p.toLowerCase();
    if (low === 'mod' || low === 'cmdorctrl' || low === 'ctrl/cmd') {
      hasMod = true;
    } else if (low === 'ctrl' || low === 'control') {
      hasCtrl = true;
    } else if (low === 'alt' || low === 'option') {
      hasAlt = true;
    } else if (low === 'shift') {
      hasShift = true;
    } else if (low === 'meta' || low === 'cmd' || low === 'command' || low === 'win' || low === 'super') {
      hasMeta = true;
    } else {
      mainKey = normalizeKeyName(p, '');
    }
  }

  if (!mainKey) return '';
  var out = [];
  if (hasMod) out.push('Mod');
  if (hasCtrl && !hasMod) out.push('Ctrl');
  if (hasAlt) out.push('Alt');
  if (hasShift) out.push('Shift');
  if (hasMeta && !hasMod) out.push('Meta');
  out.push(mainKey);
  return out.join('+');
}

export function eventToCombo(evt) {
  if (!evt) return '';
  var mainKey = normalizeKeyName(evt.key, evt.code);
  if (!mainKey) return '';
  var out = [];
  if (evt.ctrlKey) out.push('Ctrl');
  if (evt.altKey) out.push('Alt');
  if (evt.shiftKey) out.push('Shift');
  if (evt.metaKey) out.push('Meta');
  out.push(mainKey);
  return out.join('+');
}

export function eventToRecordableCombo(evt) {
  if (!evt) return '';
  var mainKey = normalizeKeyName(evt.key, evt.code);
  if (!mainKey) return '';
  var out = [];
  var isMac = isMacPlatform();
  if ((isMac && evt.metaKey && !evt.ctrlKey) || (!isMac && evt.ctrlKey && !evt.metaKey)) {
    out.push('Mod');
  } else {
    if (evt.ctrlKey) out.push('Ctrl');
    if (evt.metaKey) out.push('Meta');
  }
  if (evt.altKey) out.push('Alt');
  if (evt.shiftKey) out.push('Shift');
  out.push(mainKey);
  return out.join('+');
}

export function resolveEffectiveCombo(comboStr) {
  var norm = normalizeComboString(comboStr);
  if (!norm) return '';
  if (norm.indexOf('Mod+') === 0) {
    return (isMacPlatform() ? 'Meta+' : 'Ctrl+') + norm.slice(4);
  }
  return norm;
}

export function comboMatchesEvent(evt, bindingCombo) {
  if (!evt || !bindingCombo) return false;
  var evtCombo = eventToCombo(evt);
  if (!evtCombo) return false;
  return evtCombo === resolveEffectiveCombo(bindingCombo);
}

export function formatComboDisplay(comboStr) {
  var norm = normalizeComboString(comboStr);
  if (!norm) return 'Unassigned';
  var isMac = isMacPlatform();
  return norm
    .replace(/\bMod\b/g, isMac ? 'Cmd' : 'Ctrl')
    .replace(/\bMeta\b/g, isMac ? 'Cmd' : 'Win')
    .replace(/\bAlt\b/g, isMac ? 'Option' : 'Alt')
    .replace(/\bArrowUp\b/g, '↑')
    .replace(/\bArrowDown\b/g, '↓')
    .replace(/\bArrowLeft\b/g, '←')
    .replace(/\bArrowRight\b/g, '→')
    .replace(/\bEscape\b/g, 'Esc');
}

export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  var tag = target.tagName ? String(target.tagName).toUpperCase() : '';
  if (tag === 'TEXTAREA') return !target.readOnly && !target.disabled;
  if (tag === 'INPUT') {
    var type = target.type ? String(target.type).toLowerCase() : 'text';
    if (type === 'button' || type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'reset' || type === 'file') {
      return false;
    }
    return !target.readOnly && !target.disabled;
  }
  if (tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

function saveToLocalStorageFallback() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify({
        version: SHORTCUTS_SCHEMA_VERSION,
        bindings: state.bindings,
        prefs: state.prefs
      }));
    }
  } catch (err) {
    console.debug('[SHORTCUTS] localStorage write skipped:', err ? err.message : err);
  }
}

function migrateLegacyBindingsMap(rawBindings, storedVersion) {
  var next = Object.assign({}, rawBindings || {});
  if (Number(storedVersion || 0) >= SHORTCUTS_SCHEMA_VERSION) {
    return next;
  }
  for (var i = 0; Number(storedVersion || 0) < 3 && i < LEGACY_DEFAULT_MIGRATIONS.length; i++) {
    var rule = LEGACY_DEFAULT_MIGRATIONS[i];
    if (next[rule.id] && next[rule.id].chord === rule.from) {
      next[rule.id] = {
        chord: rule.to,
        bare: next[rule.id].bare || ''
      };
    }
  }
  // Only upgrade the old default pair. Keep custom and cleared shortcuts intact.
  var allow = next['perm.allow'];
  if (allow?.chord === 'Alt+Shift+Y' && allow.bare === 'Y') {
    for (var id of Object.keys(next)) {
      if (next[id]?.bare === 'Enter' || next[id]?.chord === 'Enter') return next;
    }
    next['perm.allow'] = { chord: allow.chord, bare: 'Enter' };
  }
  return next;
}

function loadFromLocalStorageFallback() {
  try {
    if (typeof localStorage === 'undefined') return;
    var raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return;
    var parsed = JSON.parse(raw);
    if (parsed && parsed.bindings) {
      var migrated = migrateLegacyBindingsMap(parsed.bindings, parsed.version);
      applyServerState({ bindings: migrated, prefs: parsed.prefs }, false);
    }
  } catch (err) {
    console.debug('[SHORTCUTS] localStorage read skipped:', err ? err.message : err);
  }
}

function notifyListeners() {
  for (var i = 0; i < state.listeners.length; i++) {
    try {
      state.listeners[i](getShortcutStateSnapshot());
    } catch (err) {
      console.warn('[SHORTCUTS] Listener callback error:', err ? err.message : err);
    }
  }
}

export function onShortcutsChanged(fn) {
  if (typeof fn === 'function') {
    state.listeners.push(fn);
  }
}

var lastSaveError = '';

export function reportSaveError(errMsg) {
  lastSaveError = errMsg ? String(errMsg) : '';
  notifyListeners();
}

export function getLastSaveError() {
  return lastSaveError;
}

export function clearLastSaveError() {
  lastSaveError = '';
}

export function getShortcutStateSnapshot() {
  return {
    catalog: state.catalog.slice(),
    defaults: JSON.parse(JSON.stringify(state.defaults)),
    bindings: JSON.parse(JSON.stringify(state.bindings)),
    prefs: Object.assign({}, state.prefs)
  };
}

export function applyServerState(payload, shouldPersistLocal) {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload.catalog) && payload.catalog.length > 0) {
    state.catalog = payload.catalog.slice();
    state.defaults = buildDefaultsFromCatalog(state.catalog);
  }
  if (payload.defaults && typeof payload.defaults === 'object') {
    state.defaults = Object.assign({}, state.defaults, payload.defaults);
  }
  if (payload.bindings && typeof payload.bindings === 'object') {
    var next = buildDefaultsFromCatalog(state.catalog);
    var keys = Object.keys(next);
    for (var i = 0; i < keys.length; i++) {
      var id = keys[i];
      var incoming = payload.bindings[id];
      if (incoming && typeof incoming === 'object') {
        next[id] = {
          chord: incoming.chord !== undefined ? normalizeComboString(incoming.chord) : next[id].chord,
          bare: incoming.bare !== undefined ? normalizeComboString(incoming.bare) : next[id].bare
        };
      }
    }
    state.bindings = next;
  }
  if (payload.prefs && typeof payload.prefs === 'object') {
    if (typeof payload.prefs.allowBarePermissionKeys === 'boolean') {
      state.prefs.allowBarePermissionKeys = payload.prefs.allowBarePermissionKeys;
    }
    if (typeof payload.prefs.showShortcutHints === 'boolean') {
      state.prefs.showShortcutHints = payload.prefs.showShortcutHints;
    }
  }
  if (shouldPersistLocal !== false) {
    saveToLocalStorageFallback();
  }
  applyShortcutHints();
  notifyListeners();
}

function postExtensionMessage(msg) {
  var api = (typeof window !== 'undefined' && (window.VSCODE_API || window.vscode)) || vscode;
  if (api && typeof api.postMessage === 'function') {
    api.postMessage(msg);
  }
}

export function requestKeybindingsFromHost() {
  postExtensionMessage({ type: 'loadKeybindings' });
}

export function updateSingleBinding(actionId, slot, comboValue) {
  if (!state.bindings[actionId]) return getShortcutStateSnapshot();
  var slotKey = slot === 'bare' ? 'bare' : 'chord';
  state.bindings[actionId][slotKey] = normalizeComboString(comboValue);
  saveToLocalStorageFallback();
  postExtensionMessage({
    type: 'saveKeybindings',
    bindings: state.bindings,
    prefs: state.prefs
  });
  applyShortcutHints();
  notifyListeners();
  return getShortcutStateSnapshot();
}

export function updateShortcutPrefs(partialPrefs) {
  if (!partialPrefs || typeof partialPrefs !== 'object') return getShortcutStateSnapshot();
  if (typeof partialPrefs.allowBarePermissionKeys === 'boolean') {
    state.prefs.allowBarePermissionKeys = partialPrefs.allowBarePermissionKeys;
  }
  if (typeof partialPrefs.showShortcutHints === 'boolean') {
    state.prefs.showShortcutHints = partialPrefs.showShortcutHints;
  }
  saveToLocalStorageFallback();
  postExtensionMessage({
    type: 'saveKeybindings',
    bindings: state.bindings,
    prefs: state.prefs
  });
  applyShortcutHints();
  notifyListeners();
  return getShortcutStateSnapshot();
}

export function resetSingleShortcut(actionId) {
  var def = state.defaults[actionId];
  if (def && state.bindings[actionId]) {
    state.bindings[actionId] = { chord: def.chord || '', bare: def.bare || '' };
    saveToLocalStorageFallback();
  }
  postExtensionMessage({
    type: 'resetKeybindings',
    actionId: actionId
  });
  applyShortcutHints();
  notifyListeners();
  return getShortcutStateSnapshot();
}

export function resetAllShortcuts() {
  state.bindings = buildDefaultsFromCatalog(state.catalog);
  state.prefs = { allowBarePermissionKeys: true, showShortcutHints: true };
  saveToLocalStorageFallback();
  postExtensionMessage({
    type: 'resetKeybindings'
  });
  applyShortcutHints();
  notifyListeners();
  return getShortcutStateSnapshot();
}

function scopesCanCollide(scopeA, scopeB) {
  if (scopeA === scopeB) return true;
  if (scopeA === 'global' || scopeB === 'global') return true;
  if ((scopeA === 'permission' && scopeB === 'diff') || (scopeA === 'diff' && scopeB === 'permission')) {
    return true;
  }
  return false;
}

export function findConflicts(candidateCombo, excludeActionId, slot) {
  var targetEff = resolveEffectiveCombo(candidateCombo);
  if (!targetEff) return [];
  var sourceItem = null;
  for (var i = 0; i < state.catalog.length; i++) {
    if (state.catalog[i].id === excludeActionId) {
      sourceItem = state.catalog[i];
      break;
    }
  }
  var sourceScope = sourceItem ? sourceItem.scope : 'global';
  var conflicts = [];

  for (var j = 0; j < state.catalog.length; j++) {
    var item = state.catalog[j];
    if (item.id === excludeActionId) continue;
    if (!scopesCanCollide(sourceScope, item.scope)) continue;
    var binding = state.bindings[item.id];
    if (!binding) continue;

    if (slot !== 'bare' && binding.chord && resolveEffectiveCombo(binding.chord) === targetEff) {
      conflicts.push({ id: item.id, label: item.label, slot: 'chord', combo: binding.chord });
    }
    if (slot !== 'chord' && binding.bare && resolveEffectiveCombo(binding.bare) === targetEff) {
      conflicts.push({ id: item.id, label: item.label, slot: 'bare', combo: binding.bare });
    }
  }
  return conflicts;
}

var VSCODE_MENU_MNEMONICS = {
  'Alt+F': 'Windows/Linux File menu mnemonic',
  'Alt+E': 'Windows/Linux Edit menu mnemonic',
  'Alt+S': 'Windows/Linux Selection menu mnemonic',
  'Alt+V': 'Windows/Linux View menu mnemonic',
  'Alt+G': 'Windows/Linux Go menu mnemonic',
  'Alt+R': 'Windows/Linux Run menu mnemonic',
  'Alt+T': 'Windows/Linux Terminal menu mnemonic',
  'Alt+H': 'Windows/Linux Help menu mnemonic'
};

var VSCODE_RESERVED_COMBOS = {
  'Mod+L': 'VS Code Expand Line Selection / Chat Clear',
  'Mod+S': 'VS Code Save File',
  'Mod+W': 'VS Code Close Editor Tab',
  'Mod+P': 'VS Code Quick Open',
  'Mod+N': 'VS Code New Untitled File',
  'Mod+K': 'VS Code Chord Prefix (Ctrl+K)',
  'Mod+B': 'VS Code Toggle Primary Sidebar',
  'Mod+J': 'VS Code Toggle Panel',
  'Alt+Shift+A': 'VS Code Toggle Block Comment',
  'Alt+Shift+R': 'VS Code Reveal File in Explorer',
  'Alt+Shift+F': 'VS Code Format Document',
  'Alt+Shift+I': 'VS Code Add Cursors to Line Ends',
  'Alt+Shift+O': 'VS Code Organize Imports',
  'Alt+Shift+0': 'VS Code Toggle Editor Group Layout',
  'Alt+Shift+W': 'CodeRun: Open Panel global command',
  'Alt+Shift+Z': 'CodeRun: Undo Last Edit global command',
  'Mod+Alt+N': 'Windows AltGr / Code Runner global shortcut conflict'
};

export function findVsCodeConflicts(candidateCombo, actionId) {
  var norm = normalizeComboString(candidateCombo);
  if (!norm) return [];
  var eff = resolveEffectiveCombo(norm);
  var isMac = isMacPlatform();
  var issues = [];

  if (!isMac && VSCODE_MENU_MNEMONICS[norm]) {
    issues.push(VSCODE_MENU_MNEMONICS[norm]);
  }
  if (!isMac && /^Alt\+[A-Za-z\[\]]$/.test(norm)) {
    issues.push('Windows Electron menu bar / Screen Reader Optimized may intercept single Alt+<key>');
  }
  if (!isMac && /^Mod\+Alt\+/.test(norm)) {
    issues.push('Windows AltGr / International keyboard layout conflict with Ctrl+Alt');
  }
  if (!isMac && /^Alt\+Shift\+[1-9]$/.test(norm)) {
    issues.push('Windows input-language switcher (Alt+Shift) may intercept this combo');
  }
  var keys = Object.keys(VSCODE_RESERVED_COMBOS);
  for (var i = 0; i < keys.length; i++) {
    var reserved = keys[i];
    if (resolveEffectiveCombo(reserved) === eff) {
      issues.push(VSCODE_RESERVED_COMBOS[reserved]);
    }
  }
  if (actionId && actionId !== 'nav.newChat' && resolveEffectiveCombo('Alt+Shift+N') === eff) {
    issues.push('CodeRun: New Chat global command');
  }
  if (actionId && actionId !== 'chat.focusInput' && resolveEffectiveCombo('Alt+Shift+C') === eff) {
    issues.push('CodeRun: Open Sidebar global command');
  }
  if (actionId && actionId !== 'nav.toggleSidebar' && resolveEffectiveCombo('Alt+Shift+B') === eff) {
    issues.push('CodeRun: Toggle Chats Sidebar global command');
  }
  if (actionId && actionId !== 'chat.toggleDictation' && resolveEffectiveCombo('Alt+Shift+M') === eff) {
    issues.push('CodeRun: Toggle Voice Dictation global command');
  }
  return issues;
}

export function getPrimaryHintForAction(actionId) {
  var entry = state.bindings[actionId];
  if (!entry) return '';
  if (state.prefs.allowBarePermissionKeys && entry.bare) {
    return formatComboDisplay(entry.bare);
  }
  if (entry.chord) {
    return formatComboDisplay(entry.chord);
  }
  return '';
}

export function getFullTitleSuffix(actionId) {
  var entry = state.bindings[actionId];
  if (!entry) return '';
  var parts = [];
  if (entry.chord) parts.push(formatComboDisplay(entry.chord));
  if (state.prefs.allowBarePermissionKeys && entry.bare && entry.bare !== entry.chord) {
    parts.push(formatComboDisplay(entry.bare));
  }
  return parts.length > 0 ? (' (' + parts.join(' / ') + ')') : '';
}

function setButtonTitleAndBadge(btn, baseTitle, actionId, showBadge) {
  if (!btn) return;
  if (!btn.dataset.crBaseTitle) {
    btn.dataset.crBaseTitle = btn.getAttribute('title') || baseTitle || '';
  }
  var origTitle = btn.dataset.crBaseTitle;
  var suffix = getFullTitleSuffix(actionId);
  if (origTitle) {
    btn.setAttribute('title', origTitle + suffix);
  } else if (suffix) {
    btn.setAttribute('title', suffix.trim());
  }

  var existingKbd = btn.querySelector('.cr-kbd-hint');
  if (existingKbd) {
    existingKbd.remove();
  }
  if (showBadge && state.prefs.showShortcutHints) {
    var hintText = getPrimaryHintForAction(actionId);
    if (hintText) {
      var kbd = document.createElement('kbd');
      kbd.className = 'cr-kbd-hint';
      if (actionId.startsWith('perm.')) {
        if (state.bindings[actionId].chord === 'Enter') hintText = 'Enter';
        if (/\bEnter$/.test(hintText)) {
          kbd.setAttribute('aria-label', hintText);
          hintText = hintText.replace(/\bEnter$/, '↵');
        }
      }
      kbd.textContent = hintText;
      btn.appendChild(kbd);
    }
  }
}

export function applyShortcutHints(rootEl) {
  if (typeof document === 'undefined') return;
  var scopeRoot = rootEl || document;

  var badgeTargets = [
    { selector: '.cr-controls-buttons button[data-action="allow"], .cr-permission-actions button[data-action="allow"]', action: 'perm.allow', title: 'Allow this call', badge: true },
    { selector: '.cr-controls-buttons button[data-action="deny"], .cr-permission-actions button[data-action="deny"]', action: 'perm.deny', title: 'Deny this call', badge: true },
    { selector: '.cr-controls-buttons button[data-action="always-allow"], .cr-permission-actions button[data-action="always-allow"]', action: 'perm.alwaysAllow', title: 'Allow this tool with identical arguments in this chat', badge: true },
    { selector: '.cr-controls-buttons button[data-action="always-deny"], .cr-permission-actions button[data-action="always-deny"]', action: 'perm.alwaysDeny', title: 'Always deny this tool', badge: true },
    { selector: '.cr-btn-accept-all-diffs', action: 'diff.acceptAll', title: 'Accept all pending file changes', badge: true },
    { selector: '.cr-btn-reject-all-diffs', action: 'diff.rejectAll', title: 'Reject all pending file changes', badge: true },
    { selector: '.cr-diff-accept', action: 'perm.allow', title: 'Accept this file change', badge: true },
    { selector: '.cr-diff-reject', action: 'perm.deny', title: 'Reject this file change', badge: true },
    { selector: '.cr-diff-full-btn', action: 'diff.openFull', title: 'Open in VS Code diff editor', badge: true },
    { selector: '.cr-stop-btn', action: 'chat.stopStream', title: 'Stop generation', badge: false },
    { selector: '.cr-mic-btn', action: 'chat.toggleDictation', title: 'Voice dictation', badge: false },
    { selector: '.cr-attach-btn', action: 'chat.attachImage', title: 'Attach image', badge: false },
    { selector: '.cr-clear-img-btn', action: 'chat.clearAttachment', title: 'Remove image', badge: false },
    { selector: '.cr-usage-badge', action: 'chat.toggleUsageInfo', title: 'Session Info & Tokens', badge: false },
    { selector: '#cr-compact-btn', action: 'chat.compact', title: 'Compact Conversation', badge: true },
    { selector: '#newChatBtn', action: 'nav.newChat', title: 'New chat', badge: false },
    { selector: '#rail-toggle', action: 'nav.toggleSidebar', title: 'Toggle chats', badge: false },
    { selector: '#rail-chat', action: 'nav.panelChat', title: 'Chat', badge: false },
    { selector: '#rail-settings', action: 'nav.panelSettings', title: 'Settings', badge: false },
    { selector: '#rail-rules', action: 'nav.panelRules', title: 'Rules', badge: false },
    { selector: '#rail-mcp', action: 'nav.panelMcp', title: 'Model Context Protocol (MCP)', badge: false },
    { selector: '#rail-subagents', action: 'nav.panelSubagents', title: 'Subagent Settings', badge: false },
    { selector: '#rail-shortcuts', action: 'nav.panelShortcuts', title: 'Keyboard Shortcuts', badge: false },
    { selector: '#refreshModelsBtn', action: 'nav.refreshModels', title: 'Refresh models', badge: false }
  ];

  for (var i = 0; i < badgeTargets.length; i++) {
    var spec = badgeTargets[i];
    var els = scopeRoot.querySelectorAll(spec.selector);
    for (var j = 0; j < els.length; j++) {
      setButtonTitleAndBadge(els[j], spec.title, spec.action, spec.badge);
    }
  }

  // Stamp numbered keycaps on question options 1-9
  var optEls = scopeRoot.querySelectorAll('.cr-question-banner .cr-question-option-item');
  for (var qi = 0; qi < optEls.length; qi++) {
    var optEl = optEls[qi];
    var oldOptKbd = optEl.querySelector('.cr-kbd-hint');
    if (oldOptKbd) oldOptKbd.remove();
    if (state.prefs.showShortcutHints && qi < 9) {
      var labelNum = state.prefs.allowBarePermissionKeys ? String(qi + 1) : ('Alt+' + (qi + 1));
      var kbdOpt = document.createElement('kbd');
      kbdOpt.className = 'cr-kbd-hint cr-kbd-hint--option';
      kbdOpt.textContent = labelNum;
      optEl.appendChild(kbdOpt);
    }
  }
}
