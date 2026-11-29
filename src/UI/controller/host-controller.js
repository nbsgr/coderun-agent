// host-controller.js (UI side)
// Main message receiver and router for webview frontend.
// Pure functions, traditional function declarations only. Zero business logic.

import { handleDiffResult } from '../chats/chats-diff-manager.js';
import { handleUndoComplete } from '../chats/chats-checkpoint-manager.js';
import { handleMediaDataResult } from '../chats/chats-media-manager.js';
import { handleVscodeBrowserMessage } from './browser-tools-handler.js';
import { handleKeybindingsMessage } from '../shortcuts/shortcuts-handler.js';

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
    if (message.message && typeof alert === 'function') {
      alert(message.message);
    }
  }
}
