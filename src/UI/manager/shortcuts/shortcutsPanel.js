// shortcuts-panel.js (UI view module)
// Renders the customizable Keyboard Shortcuts panel mounted inside #panel-shortcuts.
// Strict traditional function declarations only.

import * as shortcutsManager from './shortcutsRegistry.js';
import * as shortcutsHandler from '../../controller/shortcuts/shortcutsController.js';

var _panelEl = null;
var _searchQuery = '';
var _recordingTarget = null;
var _lastConflictMsg = '';
var _captureListenerAttached = false;
var _blurListenerAttached = false;
var _subscribed = false;

var CATEGORY_ORDER = [
  { key: 'permissions', title: 'Permissions & Diff Approvals' },
  { key: 'questions', title: 'Clarification Questions' },
  { key: 'composer', title: 'Chat Composer & Stream Controls' },
  { key: 'navigation', title: 'Navigation & Model Selector' }
];

var VSCODE_GLOBAL_COMMANDS = [
  { id: 'coderun.openSidebar', label: 'CodeRun: Open Sidebar & Focus Chat Input', combo: 'Alt+Shift+C' },
  { id: 'coderun.openPanel', label: 'CodeRun: Open Panel', combo: 'Alt+Shift+W' },
  { id: 'coderun.newChat', label: 'CodeRun: New Chat (when view open/focused)', combo: 'Alt+Shift+N' },
  { id: 'coderun.toggleSidebar', label: 'CodeRun: Toggle Chats Sidebar (when view open/focused)', combo: 'Alt+Shift+B' },
  { id: 'coderun.toggleDictation', label: 'CodeRun: Toggle Voice Dictation (when view open/focused)', combo: 'Alt+Shift+M' },
  { id: 'coderun.shortcut.attachImage', label: 'CodeRun: Attach Image (when view open/focused)', combo: 'Alt+Shift+T' },
  { id: 'coderun.shortcut.clearAttachment', label: 'CodeRun: Clear Attached Image (when view open/focused)', combo: 'Alt+Shift+X' },
  { id: 'coderun.shortcut.toggleUsageInfo', label: 'CodeRun: Toggle Session Info (when view open/focused)', combo: 'Alt+Shift+U' },
  { id: 'coderun.shortcut.compact', label: 'CodeRun: Compact Conversation (when view open/focused)', combo: 'Alt+Shift+K' },
  { id: 'coderun.shortcut.panelChat', label: 'CodeRun: Switch to Chat (when view open/focused)', combo: 'Ctrl+Shift+1' },
  { id: 'coderun.shortcut.panelSettings', label: 'CodeRun: Switch to Settings (when view open/focused)', combo: 'Ctrl+Shift+2' },
  { id: 'coderun.shortcut.panelRules', label: 'CodeRun: Switch to Rules (when view open/focused)', combo: 'Ctrl+Shift+3' },
  { id: 'coderun.shortcut.panelMcp', label: 'CodeRun: Switch to MCP (when view open/focused)', combo: 'Ctrl+Shift+4' },
  { id: 'coderun.shortcut.panelSubagents', label: 'CodeRun: Switch to Subagents (when view open/focused)', combo: 'Ctrl+Shift+5' },
  { id: 'coderun.shortcut.panelShortcuts', label: 'CodeRun: Switch to Shortcuts (when view open/focused)', combo: 'Ctrl+Shift+6' },
  { id: 'coderun.shortcut.prevSubView', label: 'CodeRun: Previous Chat Sub-View (when view open/focused)', combo: 'Alt+Shift+[' },
  { id: 'coderun.shortcut.nextSubView', label: 'CodeRun: Next Chat Sub-View (when view open/focused)', combo: 'Alt+Shift+]' },
  { id: 'coderun.shortcut.openModelPicker', label: 'CodeRun: Open Model Selector (when view open/focused)', combo: 'Alt+Shift+P' },
  { id: 'coderun.shortcut.refreshModels', label: 'CodeRun: Refresh Models (when view open/focused)', combo: 'Alt+Shift+G' },
  { id: 'coderun.undoLastEdit', label: 'CodeRun: Undo Last Edit', combo: 'Alt+Shift+Z' }
];

function escHtml(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function handleWindowBlurStopRecording() {
  if (_recordingTarget) {
    stopRecording();
    renderShortcutsLists();
  }
}

export function mountShortcutsPanel(panelEl) {
  if (!panelEl) return;
  stopRecording();
  _panelEl = panelEl;
  if (!_subscribed) {
    _subscribed = true;
    shortcutsManager.onShortcutsChanged(onShortcutsModelChanged);
  }
  if (!_blurListenerAttached && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', handleWindowBlurStopRecording);
    _blurListenerAttached = true;
  }
  renderPanelShell();
  renderShortcutsLists();
  bindPanelEvents();
}

export function refreshShortcutsPanel() {
  if (!_panelEl) return;
  syncPrefsCheckboxes();
  renderConflictBanner();
  renderShortcutsLists();
}

function onShortcutsModelChanged() {
  refreshShortcutsPanel();
}

function renderPanelShell() {
  var snap = shortcutsManager.getShortcutStateSnapshot();
  var isMac = shortcutsManager.isMacPlatform();

  _panelEl.innerHTML =
    '<div class="cr-shortcuts-panel">' +
      '<div class="cr-shortcuts-top-header">' +
        '<div class="cr-shortcuts-header-top-row">' +
          '<div class="cr-shortcuts-header-title-box">' +
            '<div class="cr-shortcuts-icon-box">' +
              '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
                '<rect x="2" y="4" width="20" height="16" rx="2" ry="2"></rect>' +
                '<path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"></path>' +
              '</svg>' +
            '</div>' +
            '<div class="cr-shortcuts-title-stack">' +
              '<h3 class="cr-shortcuts-title">Keyboard Shortcuts</h3>' +
              '<span class="cr-shortcuts-platform-note">' + (isMac ? 'macOS' : 'Windows / Linux') + ' · Fallback defaults preserved</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<p class="cr-shortcuts-subtitle">Click any key button below to bind a custom shortcut (Esc cancels capture). If a key is cleared, default fallback behavior stays protected on reset.</p>' +
        '<div class="cr-shortcuts-actions">' +
          '<button type="button" id="crShortcutsSaveBtn" class="cr-save-btn cr-shortcuts-action-btn" title="Save active shortcuts and preferences to profile">Save Shortcuts</button>' +
          '<button type="button" id="crShortcutsResetAllBtn" class="cr-danger-btn cr-shortcuts-action-btn" title="Restore all default fallback shortcuts and preferences">Reset to Defaults</button>' +
        '</div>' +
      '</div>' +
      '<div class="cr-shortcuts-header-divider"></div>' +
      '<div class="cr-shortcuts-prefs-card">' +
        '<div class="cr-shortcuts-pref-row">' +
          '<div class="cr-shortcuts-pref-text">' +
            '<strong>Single-key quick approvals when not typing</strong>' +
            '<span>Use quick permission keys and 1–9 when no text field is focused</span>' +
          '</div>' +
          '<label class="cr-switch sm" title="Toggle single-key quick approvals">' +
            '<input type="checkbox" id="crPrefAllowBareKeys" class="cr-switch-input" ' + (snap.prefs.allowBarePermissionKeys ? 'checked' : '') + ' />' +
            '<span class="cr-switch-slider"></span>' +
          '</label>' +
        '</div>' +
        '<div class="cr-shortcuts-pref-divider"></div>' +
        '<div class="cr-shortcuts-pref-row">' +
          '<div class="cr-shortcuts-pref-text">' +
            '<strong>Show shortcut badges on buttons</strong>' +
            '<span>Display subtle key hints on Allow/Deny, Diff, and Question buttons</span>' +
          '</div>' +
          '<label class="cr-switch sm" title="Toggle shortcut hints on buttons">' +
            '<input type="checkbox" id="crPrefShowHints" class="cr-switch-input" ' + (snap.prefs.showShortcutHints ? 'checked' : '') + ' />' +
            '<span class="cr-switch-slider"></span>' +
          '</label>' +
        '</div>' +
      '</div>' +
      '<div class="cr-shortcuts-toolbar">' +
        '<div class="cr-shortcuts-search-wrap">' +
          '<svg class="cr-shortcuts-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>' +
          '<input type="text" id="crShortcutsSearchInput" class="cr-shortcuts-search" placeholder="Search shortcuts or keys..." value="' + escHtml(_searchQuery) + '" />' +
        '</div>' +
      '</div>' +
      '<div id="crShortcutsConflictBanner" class="cr-shortcuts-conflict-banner" style="display:none;"></div>' +
      '<div id="crShortcutsGroupsContainer" class="cr-shortcuts-groups"></div>' +
    '</div>';
}

function syncPrefsCheckboxes() {
  if (!_panelEl) return;
  var snap = shortcutsManager.getShortcutStateSnapshot();
  var bareCb = _panelEl.querySelector('#crPrefAllowBareKeys');
  var hintsCb = _panelEl.querySelector('#crPrefShowHints');
  if (bareCb) bareCb.checked = Boolean(snap.prefs.allowBarePermissionKeys);
  if (hintsCb) hintsCb.checked = Boolean(snap.prefs.showShortcutHints);
}

function renderConflictBanner() {
  if (!_panelEl) return;
  var banner = _panelEl.querySelector('#crShortcutsConflictBanner');
  if (!banner) return;
  var saveErr = typeof shortcutsManager.getLastSaveError === 'function' ? shortcutsManager.getLastSaveError() : '';
  var msg = saveErr || _lastConflictMsg;
  if (msg) {
    banner.textContent = msg;
    banner.style.display = 'block';
  } else {
    banner.textContent = '';
    banner.style.display = 'none';
  }
}

function matchesSearch(item, binding, query) {
  if (!query) return true;
  var q = query.toLowerCase();
  var hay = [
    item.label,
    item.description,
    item.id,
    binding ? binding.chord : '',
    binding ? binding.bare : '',
    binding ? shortcutsManager.formatComboDisplay(binding.chord) : '',
    binding ? shortcutsManager.formatComboDisplay(binding.bare) : ''
  ].join(' ').toLowerCase();
  return hay.indexOf(q) !== -1;
}

function isBindingModified(binding, def) {
  if (!binding || !def) return false;
  return (binding.chord || '') !== (def.chord || '') || (binding.bare || '') !== (def.bare || '');
}

function renderKeySlot(actionId, slot, value, conflictsExist, conflictHint) {
  var isRecordingThis = Boolean(_recordingTarget && _recordingTarget.actionId === actionId && _recordingTarget.slot === slot);
  var displayText = isRecordingThis ? 'Press key...' : shortcutsManager.formatComboDisplay(value);
  var cls = 'cr-kbd-pill';
  if (isRecordingThis) cls += ' is-recording';
  else if (!value) cls += ' is-unassigned';
  if (conflictsExist) cls += ' is-conflict';

  var pillTitle = conflictHint ? conflictHint : 'Click to record shortcut (Esc cancels)';
  var slotLabel = slot === 'bare' ? '<span class="cr-kbd-slot-tag">Quick</span>' : '<span class="cr-kbd-slot-tag">Chord</span>';
  var clearBtn = value
    ? '<button type="button" class="cr-shortcut-mini-btn cr-shortcut-clear-btn" data-action-id="' + escHtml(actionId) + '" data-slot="' + escHtml(slot) + '" title="Clear shortcut">✕</button>'
    : '';

  return (
    '<div class="cr-kbd-slot-wrap">' +
      slotLabel +
      '<div class="cr-kbd-pill-group">' +
        '<button type="button" class="' + cls + '" data-record-action="' + escHtml(actionId) + '" data-record-slot="' + escHtml(slot) + '" title="' + escHtml(pillTitle) + '">' +
          escHtml(displayText) +
        '</button>' +
        clearBtn +
      '</div>' +
    '</div>'
  );
}

function renderShortcutsLists() {
  if (!_panelEl) return;
  var container = _panelEl.querySelector('#crShortcutsGroupsContainer');
  if (!container) return;

  var snap = shortcutsManager.getShortcutStateSnapshot();
  var html = '';

  for (var c = 0; c < CATEGORY_ORDER.length; c++) {
    var cat = CATEGORY_ORDER[c];
    var rowsHtml = '';

    for (var i = 0; i < snap.catalog.length; i++) {
      var item = snap.catalog[i];
      if (item.category !== cat.key) continue;
      var binding = snap.bindings[item.id] || { chord: '', bare: '' };
      if (!matchesSearch(item, binding, _searchQuery)) continue;

      var chordConflicts = binding.chord ? shortcutsManager.findConflicts(binding.chord, item.id, 'chord') : [];
      var vsConflicts = (binding.chord && typeof shortcutsManager.findVsCodeConflicts === 'function')
        ? shortcutsManager.findVsCodeConflicts(binding.chord)
        : [];
      var chordConflictHint = '';
      if (chordConflicts.length > 0) {
        chordConflictHint = 'Conflicts with CodeRun: ' + chordConflicts[0].label;
      } else if (vsConflicts.length > 0) {
        chordConflictHint = 'May clash with ' + vsConflicts[0];
      }
      var bareConflicts = binding.bare ? shortcutsManager.findConflicts(binding.bare, item.id, 'bare') : [];
      var bareConflictHint = bareConflicts.length > 0 ? ('Conflicts with CodeRun: ' + bareConflicts[0].label) : '';
      var supportsBare = (item.scope === 'permission' || item.scope === 'diff' || item.scope === 'question');
      var isModified = isBindingModified(binding, snap.defaults[item.id]);

      var controlsHtml = renderKeySlot(item.id, 'chord', binding.chord, chordConflicts.length > 0 || vsConflicts.length > 0, chordConflictHint);
      if (supportsBare) {
        controlsHtml += renderKeySlot(item.id, 'bare', binding.bare, bareConflicts.length > 0, bareConflictHint);
      }

      var rowHeadRight = isModified
        ? '<button type="button" class="cr-shortcut-mini-btn cr-shortcut-reset-btn" data-reset-action="' + escHtml(item.id) + '" title="Restore fallback default">Reset</button>'
        : '';

      rowsHtml +=
        '<div class="cr-shortcut-row">' +
          '<div class="cr-shortcut-info">' +
            '<div class="cr-shortcut-info-head">' +
              '<span class="cr-shortcut-label">' + escHtml(item.label) + '</span>' +
              rowHeadRight +
            '</div>' +
            '<span class="cr-shortcut-desc">' + escHtml(item.description) + '</span>' +
          '</div>' +
          '<div class="cr-shortcut-controls' + (supportsBare ? ' is-two-slot' : '') + '">' + controlsHtml + '</div>' +
        '</div>';
    }

    if (rowsHtml) {
      html +=
        '<div class="cr-shortcuts-group">' +
          '<div class="cr-shortcuts-group-header">' + escHtml(cat.title) + '</div>' +
          '<div class="cr-shortcuts-list">' + rowsHtml + '</div>' +
        '</div>';
    }
  }

  var vsRowsHtml = '';
  for (var vi = 0; vi < VSCODE_GLOBAL_COMMANDS.length; vi++) {
    var cmd = VSCODE_GLOBAL_COMMANDS[vi];
    var pseudoItem = { id: cmd.id, label: cmd.label, description: 'Editable in VS Code Keyboard Shortcuts settings' };
    if (!matchesSearch(pseudoItem, { chord: cmd.combo, bare: '' }, _searchQuery)) continue;
    vsRowsHtml +=
      '<div class="cr-shortcut-row">' +
        '<div class="cr-shortcut-info">' +
          '<div class="cr-shortcut-info-head">' +
            '<span class="cr-shortcut-label">' + escHtml(cmd.label) + '</span>' +
          '</div>' +
          '<span class="cr-shortcut-desc">' + escHtml(cmd.id) + ' · Configured in VS Code Keyboard Shortcuts</span>' +
        '</div>' +
        '<div class="cr-shortcut-controls">' +
          '<kbd class="cr-kbd-pill is-readonly">' + escHtml(shortcutsManager.formatComboDisplay(cmd.combo)) + '</kbd>' +
        '</div>' +
      '</div>';
  }
  if (vsRowsHtml) {
    html +=
      '<div class="cr-shortcuts-group">' +
        '<div class="cr-shortcuts-group-header">VS Code Global Commands</div>' +
        '<div class="cr-shortcuts-list">' + vsRowsHtml + '</div>' +
      '</div>';
  }

  if (!html) {
    html = '<div class="cr-shortcuts-empty">No shortcuts match "' + escHtml(_searchQuery) + '".</div>';
  }
  container.innerHTML = html;
}

export function stopRecording() {
  var hadTarget = Boolean(_recordingTarget);
  _recordingTarget = null;
  shortcutsHandler.setRecordingPaused(false);
  if (_captureListenerAttached && typeof document !== 'undefined') {
    document.removeEventListener('keydown', onCaptureKeyDown, true);
    _captureListenerAttached = false;
  }
  if (hadTarget && _panelEl) {
    renderShortcutsLists();
  }
}

function startRecording(actionId, slot) {
  _recordingTarget = { actionId: actionId, slot: slot };
  shortcutsHandler.setRecordingPaused(true);
  if (!_captureListenerAttached && typeof document !== 'undefined') {
    document.addEventListener('keydown', onCaptureKeyDown, true);
    _captureListenerAttached = true;
  }
  renderShortcutsLists();
}

function onCaptureKeyDown(evt) {
  if (!_recordingTarget) return;
  evt.preventDefault();
  evt.stopPropagation();

  if (evt.key === 'Escape' && !evt.ctrlKey && !evt.altKey && !evt.shiftKey && !evt.metaKey) {
    stopRecording();
    renderShortcutsLists();
    return;
  }

  var recorded = shortcutsManager.eventToRecordableCombo(evt);
  if (!recorded) {
    return;
  }

  var targetAction = _recordingTarget.actionId;
  var targetSlot = _recordingTarget.slot;
  var conflicts = shortcutsManager.findConflicts(recorded, targetAction, targetSlot);
  var vsWarnings = (targetSlot !== 'bare' && typeof shortcutsManager.findVsCodeConflicts === 'function')
    ? shortcutsManager.findVsCodeConflicts(recorded, targetAction)
    : [];
  if (conflicts.length > 0) {
    _lastConflictMsg = 'Conflict: "' + shortcutsManager.formatComboDisplay(recorded) + '" is also assigned to "' + conflicts[0].label + '". Both remain active unless cleared.';
  } else if (vsWarnings.length > 0) {
    _lastConflictMsg = 'VS Code / OS Warning: "' + shortcutsManager.formatComboDisplay(recorded) + '" clashes with ' + vsWarnings[0] + ' and may be intercepted before CodeRun sees it.';
  } else {
    _lastConflictMsg = '';
  }

  stopRecording();
  shortcutsManager.updateSingleBinding(targetAction, targetSlot, recorded);
}

function onSearchInput(evt) {
  _searchQuery = evt && evt.target ? evt.target.value : '';
  renderShortcutsLists();
}

function onSaveShortcutsClick() {
  stopRecording();
  var snap = shortcutsManager.getShortcutStateSnapshot();
  shortcutsManager.updateShortcutPrefs(snap.prefs);
  if (!_panelEl) return;
  var saveBtn = _panelEl.querySelector('#crShortcutsSaveBtn');
  if (saveBtn) {
    var origText = 'Save Shortcuts';
    saveBtn.textContent = '✓ Saved';
    setTimeout(function restoreSaveLabel() {
      if (saveBtn) saveBtn.textContent = origText;
    }, 1500);
  }
}

function onResetAllClick() {
  _lastConflictMsg = '';
  stopRecording();
  shortcutsManager.resetAllShortcuts();
}

function onAllowBareToggle(evt) {
  shortcutsManager.updateShortcutPrefs({ allowBarePermissionKeys: Boolean(evt.target.checked) });
}

function onShowHintsToggle(evt) {
  shortcutsManager.updateShortcutPrefs({ showShortcutHints: Boolean(evt.target.checked) });
}

function onGroupsContainerClick(evt) {
  if (!evt || !evt.target) return;

  var recordBtn = evt.target.closest ? evt.target.closest('[data-record-action]') : null;
  if (recordBtn) {
    var recAction = recordBtn.getAttribute('data-record-action');
    var recSlot = recordBtn.getAttribute('data-record-slot') || 'chord';
    if (_recordingTarget && _recordingTarget.actionId === recAction && _recordingTarget.slot === recSlot) {
      stopRecording();
      renderShortcutsLists();
    } else {
      startRecording(recAction, recSlot);
    }
    return;
  }

  var clearBtn = evt.target.closest ? evt.target.closest('[data-action-id]') : null;
  if (clearBtn) {
    _lastConflictMsg = '';
    stopRecording();
    shortcutsManager.updateSingleBinding(
      clearBtn.getAttribute('data-action-id'),
      clearBtn.getAttribute('data-slot') || 'chord',
      ''
    );
    return;
  }

  var resetBtn = evt.target.closest ? evt.target.closest('[data-reset-action]') : null;
  if (resetBtn) {
    _lastConflictMsg = '';
    stopRecording();
    shortcutsManager.resetSingleShortcut(resetBtn.getAttribute('data-reset-action'));
  }
}

function bindPanelEvents() {
  if (!_panelEl) return;
  var searchInput = _panelEl.querySelector('#crShortcutsSearchInput');
  if (searchInput) searchInput.oninput = onSearchInput;

  var saveBtn = _panelEl.querySelector('#crShortcutsSaveBtn');
  if (saveBtn) saveBtn.onclick = onSaveShortcutsClick;

  var resetAllBtn = _panelEl.querySelector('#crShortcutsResetAllBtn');
  if (resetAllBtn) resetAllBtn.onclick = onResetAllClick;

  var bareCb = _panelEl.querySelector('#crPrefAllowBareKeys');
  if (bareCb) bareCb.onchange = onAllowBareToggle;

  var hintsCb = _panelEl.querySelector('#crPrefShowHints');
  if (hintsCb) hintsCb.onchange = onShowHintsToggle;

  var groupsContainer = _panelEl.querySelector('#crShortcutsGroupsContainer');
  if (groupsContainer) groupsContainer.onclick = onGroupsContainerClick;
}
