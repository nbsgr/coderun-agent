import * as wp from './workPicker.js';
// Render the host-confirmed mode for one conversation.
var choices = [
  ['askFirst', 'Ask First', 'Ask before workspace access, commands and external tools. Questions and chat updates run directly.'],
  ['autoRead', 'Auto Read', 'Also allow ordinary workspace reads. Ask before edits, commands and external tools.'],
  ['autoEdit', 'Auto Edit', 'Allow ordinary workspace reads, writes and edits. Ask before deletions, commands and sensitive files.'],
  ['fullAccess', 'Full Access', 'Allow all enabled tools, including terminal, browser, MCP and project hooks.']
];

export function syncPermissionLock(chat) {
  var picker = chat?.modePicker;
  if (!picker) return;
  var locked = Boolean(chat.S?.isStreaming || chat.modeLocked || chat.modePending);
  wp.lock(chat, locked);
  var summary = picker.querySelector('summary');
  summary.setAttribute('aria-disabled', String(locked));
  summary.title = chat.modePending ? 'Updating permissions' : locked ? 'Permissions are locked while agents run' : 'Chat permissions';
  for (var button of picker.querySelectorAll('button')) button.disabled = locked;
  if (locked) {
    picker.open = false;
    picker.querySelector('.cr-mode-confirm').hidden = true;
  }
}

export function permissionPicker() {
  var html = '<details class="cr-mode"><summary aria-label="Chat permissions" title="Chat permissions">' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M12 3 4 6v6c0 5 5 8 8 10 3-2 8-5 8-10V6Z"/><path d="m8 12 3 3 5-6"/></svg>' +
    '<span class="cr-mode-label">Permissions</span><svg class="cr-mode-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary>' +
    '<div class="cr-mode-panel" role="group" aria-label="Permissions for this chat and its subagents">' +
    '<strong>Chat &amp; subagent permissions</strong>';
  for (var item of choices) {
    html += '<button type="button" data-mode="' + item[0] + '" aria-pressed="false">' + item[1] +
      '<small>' + item[2] + '</small></button>';
  }
  return html + '<div class="cr-mode-confirm" hidden>This chat and its subagents can run commands, delete files and use external tools without asking. The main agent can enable project hooks that run automatically in future Act tasks. Only enable in a trusted workspace. Explicit denials still apply.' +
    '<button type="button" class="cr-mode-enable">Enable Full Access</button>' +
    '<button type="button" class="cr-mode-cancel">Cancel</button></div>' +
    '<button type="button" class="cr-mode-reset">Reset remembered decisions</button></div></details>';
}

export function showPermissionMode(chat, mode, locked) {
  var picker = chat?.modePicker;
  if (!picker) return;
  for (var item of choices) {
    var active = item[0] === mode;
    picker.querySelector('[data-mode="' + item[0] + '"]').setAttribute('aria-pressed', String(active));
    if (active) {
      picker.dataset.current = mode;
      picker.querySelector('.cr-mode-label').textContent = item[1];
      picker.querySelector('summary').setAttribute('aria-label', 'Chat permissions, ' + item[1]);
      chat.modePending = false;
      chat.modeLocked = Boolean(locked);
      syncPermissionLock(chat);
    }
  }
}

export function mountPermissionPicker(chat) {
  var picker = chat.container.querySelector('.cr-mode');
  if (!picker || !window.VSCODE_API?.postMessage) return;
  chat.modePicker = picker;
  wp.mount(chat, syncPermissionLock);
  var warning = picker.querySelector('.cr-mode-confirm');
  var summary = picker.querySelector('summary');
  function request(mode) {
    chat.modePending = true;
    syncPermissionLock(chat);
    window.VSCODE_API.postMessage({ type: 'permissionMode', conversationId: chat.convId, mode, confirmed: mode === 'fullAccess' });
  }
  function close() {
    picker.open = false;
    warning.hidden = true;
    summary.focus();
  }
  function select(event) {
    if (chat.S?.isStreaming || chat.modeLocked || chat.modePending) {
      event.preventDefault();
      return;
    }
    var button = event.target.closest('button');
    if (!button) return;
    var mode = button.dataset.mode;
    if (mode === 'fullAccess' && picker.dataset.current !== mode) {
      warning.hidden = false;
      picker.querySelector('.cr-mode-enable').focus();
      return;
    }
    if (button.classList.contains('cr-mode-enable') && !warning.hidden) request('fullAccess');
    else if (mode) request(mode);
    else if (button.classList.contains('cr-mode-reset')) {
      window.VSCODE_API.postMessage({ type: 'clearPermissionDecision', conversationId: chat.convId });
    }
    close();
  }
  function onKey(event) {
    if (event.key === 'Escape' && picker.open) {
      event.stopPropagation();
      close();
    }
  }
  function onLeave(event) {
    if (!picker.contains(event.relatedTarget)) picker.open = false;
  }
  function onToggle() {
    if (picker.open && (chat.S?.isStreaming || chat.modeLocked || chat.modePending)) picker.open = false;
    if (!picker.open) warning.hidden = true;
  }
  picker.addEventListener('click', select);
  picker.addEventListener('keydown', onKey);
  picker.addEventListener('focusout', onLeave);
  picker.addEventListener('toggle', onToggle);
  request();
}
