// ttsControlService.js
// Manages TTS runtime state queries, settings toggles, playback stops, and broadcasts.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as cf from '../../agents/config/config.js';
import * as av from '../../main/agentview-manager.js';
import * as tm from '../ttsManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// TTS STATE & PLAYBACK COORDINATION
// ==========================================

export function getTtsSettingsState() {
  var cfg = cf.getConfig();
  var runtime = tm.getTtsRuntimeState();
  return {
    enabled: cfg.enableTts !== false,
    rate: typeof cfg.ttsRate === 'number' ? cfg.ttsRate : 1.0,
    voice: cfg.ttsVoice || '',
    speaking: runtime.speaking,
    sessionId: runtime.sessionId || '',
    activeText: runtime.activeUtterance ? runtime.activeUtterance.text : '',
    queueLength: runtime.queueLength
  };
}

export function stopSpeechPlayback(sessionId) {
  tm.stopSpeech(sessionId || '');
}

export function sendTtsState(webview) {
  var state = getTtsSettingsState();
  var payload = {
    type: 'ttsState',
    enabled: state.enabled,
    rate: state.rate,
    voice: state.voice,
    speaking: state.speaking,
    sessionId: state.sessionId,
    text: state.activeText,
    queueLength: state.queueLength
  };
  if (webview && typeof webview.postMessage === 'function') {
    wr.postWebviewMessage(webview, payload, '[TTS]');
    return;
  }
  av.broadcastToAllWebviews(payload);
}

export function broadcastTtsStatus(statusPayload) {
  var cfg = cf.getConfig();
  var payload = Object.assign({
    type: 'ttsStatus',
    enabled: cfg.enableTts !== false
  }, statusPayload || {});
  av.broadcastToAllWebviews(payload);
}

export async function toggleTtsSetting(message, webview) {
  var cfg = cf.getConfig();
  var nextEnabled = (message && typeof message.enabled === 'boolean') ? message.enabled : (cfg.enableTts === false);
  try {
    await cf.updateSetting('enableTts', nextEnabled, vscode.ConfigurationTarget.Global);
  } catch (err) {
    console.error('[TTS] Failed saving enableTts setting:', err ? err.message : err);
  }
  if (!nextEnabled) {
    tm.stopSpeech('');
  }
  sendTtsState(null);
  if (webview && typeof webview.postMessage === 'function' && av.getAllActiveWebviews().indexOf(webview) === -1) {
    sendTtsState(webview);
  }
}

export function stopOrMuteSpeech(message, webview) {
  var sessionId = (message && message.sessionId) ? String(message.sessionId) : '';
  tm.stopSpeech(sessionId);
  sendTtsState(null);
  if (webview && typeof webview.postMessage === 'function' && av.getAllActiveWebviews().indexOf(webview) === -1) {
    sendTtsState(webview);
  }
}
