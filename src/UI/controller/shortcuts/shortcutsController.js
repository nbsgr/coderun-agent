// shortcuts-handler.js (UI handler tier)
// Centralized keyboard shortcut event dispatcher and IPC handler for keybindings.
// Pure functions, traditional function declarations only.

import * as shortcutsManager from '../../manager/shortcuts/shortcutsRegistry.js';

var _listenerAttached = false;
var _listenerTarget = null;
var _recordingPaused = false;

export function setRecordingPaused(paused) {
  _recordingPaused = Boolean(paused);
}

export function handleKeybindingsMessage(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'keybindingsSaved' && message.success === false) {
    if (typeof shortcutsManager.reportSaveError === 'function') {
      shortcutsManager.reportSaveError(message.error || 'Failed to save keyboard shortcuts.');
    }
    return;
  }
  if (message.type === 'keybindingsLoaded' || message.type === 'keybindingsSaved') {
    if (typeof shortcutsManager.clearLastSaveError === 'function') {
      shortcutsManager.clearLastSaveError();
    }
    shortcutsManager.applyServerState({
      bindings: message.bindings,
      prefs: message.prefs,
      defaults: message.defaults,
      catalog: message.catalog
    }, true);
  }
}

export function registerShortcutListener() {
  if (_listenerAttached) return;
  var target = (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    ? window
    : (typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document : null);
  if (!target) return;
  _listenerAttached = true;
  _listenerTarget = target;
  target.addEventListener('keydown', handleGlobalKeyDown, true);
}

export function unregisterShortcutListener() {
  if (!_listenerAttached || !_listenerTarget) return;
  if (typeof _listenerTarget.removeEventListener === 'function') {
    _listenerTarget.removeEventListener('keydown', handleGlobalKeyDown, true);
  }
  _listenerAttached = false;
  _listenerTarget = null;
}

function isVisibleEl(el) {
  if (!el) return false;
  var cur = el;
  while (cur) {
    if (cur.style && cur.style.display === 'none') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        var cs = window.getComputedStyle(cur);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch (_) {
        /* ignore non-DOM mock elements */
      }
    }
    cur = cur.parentElement;
  }
  return true;
}

function clickFirstVisible(selectors) {
  for (var i = 0; i < selectors.length; i++) {
    var list = document.querySelectorAll(selectors[i]);
    for (var j = 0; j < list.length; j++) {
      if (isVisibleEl(list[j]) && !list[j].disabled) {
        list[j].click();
        return true;
      }
    }
  }
  return false;
}

function getActiveQuestionBanner() {
  var banner = document.querySelector('.cr-question-banner');
  if (!banner || !isVisibleEl(banner)) return null;
  return banner;
}

function hasPendingPermissionsOrDiffs() {
  var controlsPanel = document.querySelector('.cr-agent-controls-panel');
  if (controlsPanel && isVisibleEl(controlsPanel)) return true;
  var pendingPerm = document.querySelector('.cr-permission-actions button[data-action="allow"]');
  if (pendingPerm && isVisibleEl(pendingPerm)) return true;
  var pendingDiff = document.querySelector('.cr-diff-card[data-diff-status="pending"] .cr-diff-accept');
  if (pendingDiff && isVisibleEl(pendingDiff)) return true;
  return false;
}

function closeOpenOverlaysOnEscape() {
  var mcpModal = document.getElementById('mcpModalOverlay');
  if (mcpModal && isVisibleEl(mcpModal)) {
    var closeMcp = document.getElementById('closeMcpModalBtn');
    if (closeMcp) closeMcp.click();
    return true;
  }

  var modelList = document.getElementById('modelDropdownList');
  if (modelList && isVisibleEl(modelList)) {
    modelList.style.display = 'none';
    return true;
  }

  var subModelList = document.getElementById('subagentModelDropdownList');
  if (subModelList && isVisibleEl(subModelList)) {
    subModelList.style.display = 'none';
    return true;
  }

  var usageCard = document.querySelector('.cr-usage-card.cr-usage-card--open, .cr-usage-card.open');
  if (usageCard && isVisibleEl(usageCard)) {
    var closeUsage = document.querySelector('.cr-usage-close-btn');
    if (closeUsage) closeUsage.click();
    if (usageCard.classList) {
      usageCard.classList.remove('cr-usage-card--open');
      usageCard.classList.remove('open');
    }
    return true;
  }

  return false;
}

function stepQuestionSelection(banner, delta) {
  var items = banner.querySelectorAll('.cr-question-option-item');
  if (!items || items.length === 0) return false;
  var currentIdx = -1;
  for (var i = 0; i < items.length; i++) {
    if (items[i].classList.contains('selected')) {
      currentIdx = i;
      break;
    }
  }
  var nextIdx = currentIdx === -1 ? (delta > 0 ? 0 : items.length - 1) : (currentIdx + delta + items.length) % items.length;
  for (var j = 0; j < items.length; j++) {
    items[j].classList.remove('selected');
  }
  items[nextIdx].classList.add('selected');
  if (typeof items[nextIdx].scrollIntoView === 'function') {
    items[nextIdx].scrollIntoView({ block: 'nearest' });
  }
  return true;
}

function cycleChatSubView(delta) {
  var ids = ['viewNavChatsBtn', 'viewNavTracesBtn', 'viewNavSubagentsBtn', 'viewNavSubagentTracesBtn'];
  var activeIdx = 0;
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el && el.classList.contains('active')) {
      activeIdx = i;
      break;
    }
  }
  var targetIdx = (activeIdx + delta + ids.length) % ids.length;
  var targetEl = document.getElementById(ids[targetIdx]);
  if (targetEl) {
    targetEl.click();
    return true;
  }
  return false;
}

function findMatchingActionForScope(evt, snap, allowedScopes, isTypingInField) {
  var allowBare = Boolean(snap.prefs && snap.prefs.allowBarePermissionKeys);
  for (var i = 0; i < snap.catalog.length; i++) {
    var item = snap.catalog[i];
    if (allowedScopes.indexOf(item.scope) === -1) continue;
    var binding = snap.bindings[item.id];
    if (!binding) continue;

    if (binding.chord && shortcutsManager.comboMatchesEvent(evt, binding.chord)) {
      var chordHasModifier = Boolean(evt.altKey || evt.ctrlKey || evt.metaKey || item.id === 'chat.stopStream');
      if (!isTypingInField || chordHasModifier) {
        return item.id;
      }
    }
    if (!isTypingInField && allowBare && binding.bare && shortcutsManager.comboMatchesEvent(evt, binding.bare)) {
      return item.id;
    }
  }
  return null;
}

function ensureChatComposerVisible() {
  var chatPanel = document.getElementById('panel-chat');
  if (chatPanel && !isVisibleEl(chatPanel)) {
    clickFirstVisible(['#rail-chat']);
  }
  var chatArea = document.getElementById('chat-area-container');
  if (chatArea && !isVisibleEl(chatArea)) {
    clickFirstVisible(['#viewNavChatsBtn']);
  }
}

export function executeShortcutAction(actionId, evt) {
  if (!actionId) return false;

  if (actionId === 'perm.allow') {
    return clickFirstVisible([
      '.cr-agent-controls-panel .cr-controls-buttons button[data-action="allow"]',
      '.cr-permission-actions button[data-action="allow"]',
      '.cr-diff-card[data-diff-status="pending"] .cr-diff-accept'
    ]);
  }
  if (actionId === 'perm.deny') {
    return clickFirstVisible([
      '.cr-agent-controls-panel .cr-controls-buttons button[data-action="deny"]',
      '.cr-permission-actions button[data-action="deny"]',
      '.cr-diff-card[data-diff-status="pending"] .cr-diff-reject'
    ]);
  }
  if (actionId === 'perm.alwaysAllow') {
    return clickFirstVisible([
      '.cr-agent-controls-panel .cr-controls-buttons button[data-action="always-allow"]',
      '.cr-permission-actions button[data-action="always-allow"]'
    ]);
  }
  if (actionId === 'perm.alwaysDeny') {
    return clickFirstVisible([
      '.cr-agent-controls-panel .cr-controls-buttons button[data-action="always-deny"]',
      '.cr-permission-actions button[data-action="always-deny"]'
    ]);
  }
  if (actionId === 'diff.acceptAll') {
    return clickFirstVisible([
      '.cr-btn-accept-all-diffs',
      '.cr-diff-card[data-diff-status="pending"] .cr-diff-accept'
    ]);
  }
  if (actionId === 'diff.rejectAll') {
    return clickFirstVisible([
      '.cr-btn-reject-all-diffs',
      '.cr-diff-card[data-diff-status="pending"] .cr-diff-reject'
    ]);
  }
  if (actionId === 'diff.openFull') {
    return clickFirstVisible(['.cr-diff-card[data-diff-status="pending"] .cr-diff-full-btn']);
  }

  var banner = getActiveQuestionBanner();
  if (actionId === 'question.prevOption' && banner) {
    return stepQuestionSelection(banner, -1);
  }
  if (actionId === 'question.nextOption' && banner) {
    return stepQuestionSelection(banner, 1);
  }
  if (actionId === 'question.focusInput' && banner) {
    var qInput = banner.querySelector('.cr-question-custom-input');
    if (qInput) {
      qInput.focus();
      return true;
    }
    return false;
  }

  if (actionId === 'chat.stopStream') {
    if (closeOpenOverlaysOnEscape()) return true;
    if (clickFirstVisible(['.cr-stop-btn'])) return true;
    if (evt && evt.target && evt.target.classList &&
        (evt.target.classList.contains('cr-question-custom-input') || evt.target.classList.contains('cr-textarea')) &&
        typeof evt.target.blur === 'function') {
      evt.target.blur();
      return true;
    }
    return false;
  }
  if (actionId === 'chat.toggleDictation') {
    ensureChatComposerVisible();
    return clickFirstVisible(['.cr-mic-btn']);
  }
  if (actionId === 'chat.attachImage') {
    ensureChatComposerVisible();
    return clickFirstVisible(['.cr-attach-btn']);
  }
  if (actionId === 'chat.clearAttachment') return clickFirstVisible(['.cr-clear-img-btn']);
  if (actionId === 'chat.toggleUsageInfo') {
    ensureChatComposerVisible();
    return clickFirstVisible(['.cr-usage-badge']);
  }
  if (actionId === 'chat.compact') {
    ensureChatComposerVisible();
    var compactBtn = document.querySelector('#cr-compact-btn');
    if (compactBtn && !compactBtn.disabled && isVisibleEl(compactBtn)) {
      compactBtn.click();
      return true;
    }
    return false;
  }
  if (actionId === 'chat.focusInput') {
    ensureChatComposerVisible();
    var textarea = document.querySelector('.cr-textarea');
    if (textarea && !textarea.disabled) {
      textarea.focus();
      return true;
    }
    return false;
  }

  if (actionId === 'nav.newChat') {
    if (typeof window !== 'undefined' && typeof window.createNewChat === 'function') {
      window.createNewChat();
      return true;
    }
    ensureChatComposerVisible();
    return clickFirstVisible(['#newChatBtn']);
  }
  if (actionId === 'nav.toggleSidebar') {
    if (typeof window !== 'undefined' && typeof window.toggleSidebar === 'function') {
      window.toggleSidebar();
      return true;
    }
    return clickFirstVisible(['#rail-toggle']);
  }
  if (actionId === 'nav.panelChat') return clickFirstVisible(['#rail-chat']);
  if (actionId === 'nav.panelSettings') return clickFirstVisible(['#rail-settings']);
  if (actionId === 'nav.panelRules') return clickFirstVisible(['#rail-rules']);
  if (actionId === 'nav.panelMcp') return clickFirstVisible(['#rail-mcp']);
  if (actionId === 'nav.panelSubagents') return clickFirstVisible(['#rail-subagents']);
  if (actionId === 'nav.panelShortcuts') return clickFirstVisible(['#rail-shortcuts']);
  if (actionId === 'nav.prevSubView') return cycleChatSubView(-1);
  if (actionId === 'nav.nextSubView') return cycleChatSubView(1);
  if (actionId === 'nav.openModelPicker') {
    clickFirstVisible(['#rail-chat']);
    return clickFirstVisible(['#modelInput']);
  }
  if (actionId === 'nav.refreshModels') return clickFirstVisible(['#refreshModelsBtn']);

  return false;
}

export function handleGlobalKeyDown(evt) {
  if (!evt || _recordingPaused || evt.defaultPrevented || evt.isComposing || evt.keyCode === 229) return false;
  var plainEnter = evt.key === 'Enter' && !evt.altKey && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey;
  if (plainEnter) {
    // Capture runs before native controls. Enter must activate the focused action.
    var control = evt.target?.closest?.('button, input, textarea, select, summary, a[href], [role="button"], [role="menuitem"], [contenteditable]');
    if (evt.repeat && control?.closest('.cr-controls-buttons, .cr-permission-actions, .cr-diff-card')) {
      evt.preventDefault();
      return true;
    }
    if (control || evt.repeat) return false;
  }
  var snap = shortcutsManager.getShortcutStateSnapshot();
  var isTyping = shortcutsManager.isEditableTarget(evt.target);

  // 1. Contextual Clarification Question Banner numeric 1-9 and Enter on selected option
  var banner = getActiveQuestionBanner();
  if (banner && !isTyping) {
    var rawNumMatch = String(evt.key || '').match(/^([1-9])$/);
    var digitIndex = rawNumMatch ? (parseInt(rawNumMatch[1], 10) - 1) : -1;
    var allowNumShortcut = digitIndex >= 0 && (Boolean(evt.altKey) || Boolean(snap.prefs && snap.prefs.allowBarePermissionKeys));
    if (allowNumShortcut && !evt.ctrlKey && !evt.metaKey) {
      var optItems = banner.querySelectorAll('.cr-question-option-item');
      if (optItems && optItems[digitIndex]) {
        evt.preventDefault();
        optItems[digitIndex].click();
        return true;
      }
    }
    if (plainEnter) {
      var selectedOpt = banner.querySelector('.cr-question-option-item.selected');
      if (selectedOpt) {
        evt.preventDefault();
        selectedOpt.click();
        return true;
      }
      return false;
    }
  }

  // 2. Prioritize Question actions when question banner is visible
  if (banner) {
    var qAction = findMatchingActionForScope(evt, snap, ['question'], isTyping);
    if (qAction && executeShortcutAction(qAction, evt)) {
      if (typeof evt.preventDefault === 'function') evt.preventDefault();
      if (typeof evt.stopPropagation === 'function') evt.stopPropagation();
      return true;
    }
  }

  // 3. Prioritize Permission / Diff actions when pending items exist
  if (!evt.repeat && hasPendingPermissionsOrDiffs()) {
    // Never fall through to a different card or diff while the host confirms a choice.
    var waiting = document.querySelector('.cr-agent-controls-panel button[data-action]:disabled');
    if (waiting && isVisibleEl(waiting)) return false;
    var permAction = findMatchingActionForScope(evt, snap, ['permission', 'diff'], isTyping);
    if (permAction && executeShortcutAction(permAction, evt)) {
      if (typeof evt.preventDefault === 'function') evt.preventDefault();
      if (typeof evt.stopPropagation === 'function') evt.stopPropagation();
      return true;
    }
  }

  // 4. Global Composer & Navigation shortcuts
  var globalAction = findMatchingActionForScope(evt, snap, ['global'], isTyping);
  if (globalAction && executeShortcutAction(globalAction, evt)) {
    if (typeof evt.preventDefault === 'function') evt.preventDefault();
    if (typeof evt.stopPropagation === 'function') evt.stopPropagation();
    return true;
  }

  return false;
}
