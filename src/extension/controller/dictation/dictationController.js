// dictationController.js
// Pure controller routing startDictation and stopDictation IPC requests.
// Pure functions, traditional function declarations only.

import * as dc from '../../manager/dictation/dictationCoordinator.js';
import * as sc from '../../manager/dictation/sttControlService.js';

// ==========================================
// DICTATION (ASR / STT) CONTROLLER
// ==========================================

export function handleStartDictation(message, webview, context, options) {
  return dc.startDictationCoordinator(message, webview, context, options);
}

export function handleStopDictation(webview) {
  return dc.stopDictationCoordinator(webview);
}

export function handleGetSttState(webview, context) {
  return sc.sendSttState(webview, context);
}

export function handleToggleStt(message, webview, context) {
  return sc.toggleSttSetting(message, webview, context);
}

export function handlePrepareSttModel(webview, context, options) {
  return sc.prepareSttModelWithConsent(webview, context, options);
}
