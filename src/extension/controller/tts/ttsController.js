// ttsController.js
// Pure controller routing TTS state, toggle, mute, and stop IPC requests.
// Pure functions, traditional function declarations only.

import * as tc from '../../manager/tts/ttsControlService.js';

// ==========================================
// TEXT-TO-SPEECH CONTROLLER
// ==========================================

export function sendTtsState(webview) {
  return tc.sendTtsState(webview);
}

export function handleToggleTts(message, webview) {
  return tc.toggleTtsSetting(message, webview);
}

export function handleStopSpeech(message, webview) {
  return tc.stopOrMuteSpeech(message, webview);
}

export function handleMuteCurrentSpeech(message, webview) {
  return tc.stopOrMuteSpeech(message, webview);
}
