// host-controller.js (UI side)
// Main message receiver and router for webview frontend.
// Pure functions, traditional function declarations only. Zero business logic.

import { handleDiffResult } from '../chats/chats-diff-manager.js';
import { handleUndoComplete } from '../chats/chats-checkpoint-manager.js';
import { handleMediaDataResult } from '../chats/chats-media-manager.js';
import { handleVscodeBrowserMessage } from './browser-tools-handler.js';
import { handleKeybindingsMessage, executeShortcutAction } from '../shortcuts/shortcuts-handler.js';

var listeners = [];

export function registerresponses() {
  console.log('[CODERUN UI] host-controller initialized');
  if (typeof window !== 'undefined') {
    window.CODERUN_HOST_CONTROLLER_ACTIVE = true;
    window.subscribeToHostMessages = subscribeToHostMessages;
  }
  window.addEventListener('message', receivemessage);
}

export function subscribeToHostMessages(listenerFn) {
  if (typeof listenerFn === 'function') {
    listeners.push(listenerFn);
  }
}

function receivemessage(event) {
  console.log('[CODERUN UI] Webview received message:', event.data ? (event.data.type || event.data.id) : event);
  ondidreceivemessage(event.data);
}

function ondidreceivemessage(message) {
  if (!message || typeof message !== 'object') return;
  handlemessage(message);

  for (var i = 0; i < listeners.length; i++) {
    try {
      listeners[i](message);
    } catch (e) {
      console.debug('[CODERUN UI] Listener error:', e ? e.message : e);
    }
  }
}

function handlemessage(message) {
  var msgType = message.type || message.id;

  if (msgType === 'diffResult') {
    handleDiffResult(message);
  } else if (msgType === 'undoComplete') {
    handleUndoComplete(message);
  } else if (msgType === 'mediaDataResult') {
    handleMediaDataResult(message);
  } else if (msgType === 'vscodeBrowserState' || msgType === 'vscodeBrowserEvent') {
    handleVscodeBrowserMessage(message);
  } else if (msgType === 'keybindingsLoaded' || msgType === 'keybindingsSaved') {
    handleKeybindingsMessage(message);
  } else if (msgType === 'shortcutAction' && message.actionId) {
    executeShortcutAction(message.actionId, null);
  } else if (
    msgType === 'dictationStatus' ||
    msgType === 'dictationPartial' ||
    msgType === 'dictationFinal' ||
    msgType === 'dictationError'
  ) {
    if (typeof window !== 'undefined' && typeof window.handleDictationMessage === 'function') {
      window.handleDictationMessage(message);
    }
  } else if (msgType === 'ttsState' || msgType === 'ttsStatus') {
    if (typeof window !== 'undefined' && typeof window.handleTtsMessage === 'function') {
      window.handleTtsMessage(message);
    }
  } else if (msgType === 'showAlert') {
    if (message.message) {
      showNonBlockingToast(String(message.message));
    }
  }
}

function showNonBlockingToast(text) {
  if (typeof document === 'undefined' || !document.body) {
    console.warn('[CODERUN UI] Notification:', text);
    return;
  }
  var toastId = 'cr-nonblocking-toast';
  var existing = document.getElementById(toastId);
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
  var toast = document.createElement('div');
  toast.id = toastId;
  toast.setAttribute('role', 'status');
  toast.style.position = 'fixed';
  toast.style.bottom = '16px';
  toast.style.right = '16px';
  toast.style.zIndex = '99999';
  toast.style.maxWidth = '360px';
  toast.style.padding = '10px 14px';
  toast.style.borderRadius = '6px';
  toast.style.background = 'var(--vscode-notifications-background, #252526)';
  toast.style.color = 'var(--vscode-notifications-foreground, #cccccc)';
  toast.style.border = '1px solid var(--vscode-notifications-border, #454545)';
  toast.style.boxShadow = '0 4px 12px rgba(0,0,0,0.35)';
  toast.style.fontSize = '12px';
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(function removeToast() {
    if (toast && toast.parentNode) {
      toast.parentNode.removeChild(toast);
    }
  }, 5000);
}
