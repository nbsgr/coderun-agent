// dictationController.js
// Pure controller routing startDictation and stopDictation IPC requests.
// Pure functions, traditional function declarations only.

import * as dc from '../../manager/dictation/dictationCoordinator.js';

// ==========================================
// DICTATION (ASR / STT) CONTROLLER
// ==========================================

export function handleStartDictation(message, webview, context, options) {
  return dc.startDictationCoordinator(message, webview, context, options);
}

export function handleStopDictation(webview) {
  return dc.stopDictationCoordinator(webview);
}
