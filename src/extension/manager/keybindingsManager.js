// keybindingsManager.js (extension manager tier)
// Stores, validates, normalizes, and resets customizable keyboard shortcuts in VS Code globalState.
// Pure module functions, traditional function declarations only.

import * as ks from '../repository/shortcuts/keybindingsStore.js';

export var KEYBINDINGS_STORAGE_KEY = 'coderun_keybindings';
export var KEYBINDINGS_SCHEMA_VERSION = 4;

var LEGACY_DEFAULT_CHORD_MIGRATIONS = [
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

export var SHORTCUT_CATALOG = [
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

export var DEFAULT_SHORTCUT_PREFS = {
  allowBarePermissionKeys: true,
  showShortcutHints: true
};

var VALID_ACTION_MAP = buildValidActionMap();

function buildValidActionMap() {
  var map = {};
  for (var i = 0; i < SHORTCUT_CATALOG.length; i++) {
    map[SHORTCUT_CATALOG[i].id] = SHORTCUT_CATALOG[i];
  }
  return map;
}

export function buildDefaultBindings() {
  var defaults = {};
  for (var i = 0; i < SHORTCUT_CATALOG.length; i++) {
    var item = SHORTCUT_CATALOG[i];
    defaults[item.id] = {
      chord: item.defaultChord || '',
      bare: item.defaultBare || ''
    };
  }
  return defaults;
}

function normalizeMainKeyToken(token) {
  if (!token) return '';
  var t = String(token).trim();
  if (!t) return '';
  var lower = t.toLowerCase();
  if (lower === 'esc' || lower === 'escape') return 'Escape';
  if (lower === 'enter' || lower === 'return') return 'Enter';
  if (lower === 'space' || lower === 'spacebar' || t === ' ') return 'Space';
  if (lower === 'arrowup' || lower === 'up') return 'ArrowUp';
  if (lower === 'arrowdown' || lower === 'down') return 'ArrowDown';
  if (lower === 'arrowleft' || lower === 'left') return 'ArrowLeft';
  if (lower === 'arrowright' || lower === 'right') return 'ArrowRight';
  if (lower === 'backspace') return 'Backspace';
  if (lower === 'delete' || lower === 'del') return 'Delete';
  if (lower === 'tab') return 'Tab';
  if (/^f([1-9]|1[0-2])$/i.test(t)) return t.toUpperCase();
  if (t.length === 1) return t.toUpperCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function normalizeShortcutCombo(raw) {
  if (raw === null || raw === undefined) return '';
  var trimmed = String(raw).trim();
  if (!trimmed) return '';

  var parts = trimmed.split('+');
  var hasMod = false;
  var hasCtrl = false;
  var hasAlt = false;
  var hasShift = false;
  var hasMeta = false;
  var mainKey = '';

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
      mainKey = normalizeMainKeyToken(p);
    }
  }

  if (!mainKey) return '';
  if (mainKey === 'Control' || mainKey === 'Shift' || mainKey === 'Alt' || mainKey === 'Meta') {
    return '';
  }

  var out = [];
  if (hasMod) out.push('Mod');
  if (hasCtrl && !hasMod) out.push('Ctrl');
  if (hasAlt) out.push('Alt');
  if (hasShift) out.push('Shift');
  if (hasMeta && !hasMod) out.push('Meta');
  out.push(mainKey);
  return out.join('+');
}

export function sanitizeBindingsPayload(rawBindings) {
  var merged = buildDefaultBindings();
  if (!rawBindings || typeof rawBindings !== 'object') {
    return merged;
  }

  var keys = Object.keys(rawBindings);
  for (var i = 0; i < keys.length; i++) {
    var actionId = keys[i];
    if (!VALID_ACTION_MAP[actionId]) continue;
    var entry = rawBindings[actionId];
    if (typeof entry === 'string') {
      merged[actionId] = {
        chord: normalizeShortcutCombo(entry),
        bare: merged[actionId].bare
      };
    } else if (entry && typeof entry === 'object') {
      var nextChord = entry.chord !== undefined ? normalizeShortcutCombo(entry.chord) : merged[actionId].chord;
      var nextBare = entry.bare !== undefined ? normalizeShortcutCombo(entry.bare) : merged[actionId].bare;
      merged[actionId] = {
        chord: nextChord,
        bare: nextBare
      };
    }
  }
  return merged;
}

export function sanitizePrefsPayload(rawPrefs) {
  var prefs = {
    allowBarePermissionKeys: DEFAULT_SHORTCUT_PREFS.allowBarePermissionKeys,
    showShortcutHints: DEFAULT_SHORTCUT_PREFS.showShortcutHints
  };
  if (rawPrefs && typeof rawPrefs === 'object') {
    if (typeof rawPrefs.allowBarePermissionKeys === 'boolean') {
      prefs.allowBarePermissionKeys = rawPrefs.allowBarePermissionKeys;
    }
    if (typeof rawPrefs.showShortcutHints === 'boolean') {
      prefs.showShortcutHints = rawPrefs.showShortcutHints;
    }
  }
  return prefs;
}

export function migrateLegacyBindings(bindings, storedVersion) {
  var next = Object.assign({}, bindings || {});
  if (Number(storedVersion || 0) >= KEYBINDINGS_SCHEMA_VERSION) {
    return next;
  }
  for (var i = 0; Number(storedVersion || 0) < 3 && i < LEGACY_DEFAULT_CHORD_MIGRATIONS.length; i++) {
    var rule = LEGACY_DEFAULT_CHORD_MIGRATIONS[i];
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

export function getKeybindingsPayload(extensionContext) {
  var stored = ks.readStoredKeybindings(extensionContext);

  var sanitized = sanitizeBindingsPayload(stored && stored.bindings);
  var migrated = stored ? migrateLegacyBindings(sanitized, stored.version) : sanitized;

  return {
    version: KEYBINDINGS_SCHEMA_VERSION,
    bindings: migrated,
    prefs: sanitizePrefsPayload(stored && stored.prefs),
    defaults: buildDefaultBindings(),
    defaultPrefs: {
      allowBarePermissionKeys: DEFAULT_SHORTCUT_PREFS.allowBarePermissionKeys,
      showShortcutHints: DEFAULT_SHORTCUT_PREFS.showShortcutHints
    },
    catalog: SHORTCUT_CATALOG
  };
}

export async function saveKeybindingsPayload(extensionContext, rawBindings, rawPrefs) {
  var existing = getKeybindingsPayload(extensionContext);
  var nextBindings = rawBindings !== undefined ? sanitizeBindingsPayload(rawBindings) : existing.bindings;
  var nextPrefs = rawPrefs !== undefined ? sanitizePrefsPayload(rawPrefs) : existing.prefs;

  var persisted = {
    version: KEYBINDINGS_SCHEMA_VERSION,
    bindings: nextBindings,
    prefs: nextPrefs
  };

  await ks.writeStoredKeybindings(extensionContext, persisted);

  return {
    bindings: nextBindings,
    prefs: nextPrefs,
    defaults: buildDefaultBindings(),
    defaultPrefs: {
      allowBarePermissionKeys: DEFAULT_SHORTCUT_PREFS.allowBarePermissionKeys,
      showShortcutHints: DEFAULT_SHORTCUT_PREFS.showShortcutHints
    },
    catalog: SHORTCUT_CATALOG
  };
}

export async function resetKeybindingsPayload(extensionContext, actionId) {
  var payload;
  if (actionId) {
    if (!VALID_ACTION_MAP[actionId]) {
      throw new Error('Unknown shortcut actionId: ' + String(actionId));
    }
    var current = getKeybindingsPayload(extensionContext);
    var defaults = buildDefaultBindings();
    current.bindings[actionId] = {
      chord: defaults[actionId].chord,
      bare: defaults[actionId].bare
    };
    payload = await saveKeybindingsPayload(extensionContext, current.bindings, current.prefs);
  } else {
    payload = await saveKeybindingsPayload(extensionContext, buildDefaultBindings(), DEFAULT_SHORTCUT_PREFS);
  }
  return payload;
}
