// ttshandler.js (extension side)
// Coordinates webview TTS mute/stop controls and broadcasts TTS runtime status.
// Strict traditional function declarations only.

import * as vscode from 'vscode';
import * as config from '../agents/config.js';
import { broadcastToAllWebviews, getAllActiveWebviews } from '../main/agentview-manager.js';
import { getTtsRuntimeState, stopSpeech } from './ttsManager.js';

export function getTtsSettingsState() {
  var cfg = config.getConfig();
  var runtime = getTtsRuntimeState();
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
    webview.postMessage(payload);
    return;
  }
  broadcastToAllWebviews(payload);
}

export function broadcastTtsStatus(statusPayload) {
  var cfg = config.getConfig();
  var payload = Object.assign({
    type: 'ttsStatus',
    enabled: cfg.enableTts !== false
  }, statusPayload || {});
  broadcastToAllWebviews(payload);
}

export async function handleToggleTts(message, webview) {
  var cfg = config.getConfig();
  var nextEnabled;
  if (message && typeof message.enabled === 'boolean') {
    nextEnabled = message.enabled;
  } else {
    nextEnabled = cfg.enableTts === false;
  }

  try {
    await config.updateSetting('enableTts', nextEnabled, vscode.ConfigurationTarget.Global);
  } catch (err) {
    console.error('[TTS] Failed saving enableTts setting:', err ? err.message : err);
  }

  if (!nextEnabled) {
    stopSpeech('');
  }

  sendTtsState(null);
  if (webview && typeof webview.postMessage === 'function' && getAllActiveWebviews().indexOf(webview) === -1) {
    sendTtsState(webview);
  }
}

export function handleStopSpeech(message, webview) {
  var sessionId = (message && message.sessionId) ? String(message.sessionId) : '';
  stopSpeech(sessionId);
  sendTtsState(null);
  if (webview && typeof webview.postMessage === 'function' && getAllActiveWebviews().indexOf(webview) === -1) {
    sendTtsState(webview);
  }
}

export function handleMuteCurrentSpeech(message, webview) {
  var sessionId = (message && message.sessionId) ? String(message.sessionId) : '';
  stopSpeech(sessionId);
  sendTtsState(null);
  if (webview && typeof webview.postMessage === 'function' && getAllActiveWebviews().indexOf(webview) === -1) {
    sendTtsState(webview);
  }
}
