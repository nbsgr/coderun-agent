// host-controller.js (UI side)
// Main message listener and pure IPC router for the webview frontend.
// Pure functions, traditional function declarations only. Zero business logic.

import * as hr from './ipc/hostMessageRouter.js';

var listeners = [];

// ==========================================
// HOST MESSAGE SUBSCRIPTION & ROUTING
// ==========================================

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
  hr.routeHostMessage(message);

  for (var i = 0; i < listeners.length; i++) {
    try {
      listeners[i](message);
    } catch (e) {
      console.debug('[CODERUN UI] Listener error:', e ? e.message : e);
    }
  }
}
