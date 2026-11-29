// dictationhandler.js
// Handler coordinating Webview dictation requests with dictationManager.
// Strict traditional function declarations only.

import * as path from 'node:path';
import {
  DICTATION_INSTALL_INIT_KEY,
  startDictationSession,
  stopDictationSession,
  isDictationActive
} from './dictationManager.js';

function sendDictationMessage(webview, payload) {
  if (webview && typeof webview.postMessage === 'function') {
    try {
      webview.postMessage(payload);
    } catch (e) {
      console.warn('[CODERUN ASR] Could not send dictation update:', e ? e.message : e);
    }
  }
}

export async function handleStartDictation(message, webview, context) {
  var langTag = (message && message.langTag) ? String(message.langTag) : '<en-US>';
  var startupStartedAt = Date.now();
  var readyLogged = false;
  function onDictationStatus(status) {
    if (status === 'listening' && !readyLogged) {
      readyLogged = true;
      console.log('[DICTATION] Capture ready after ' + (Date.now() - startupStartedAt) + 'ms.');
      if (context && context.globalState && typeof context.globalState.get === 'function' && !context.globalState.get(DICTATION_INSTALL_INIT_KEY, false)) {
        try {
          Promise.resolve(context.globalState.update(DICTATION_INSTALL_INIT_KEY, true)).catch(function onFlagErr(flagErr) {
            console.debug('[DICTATION] Could not persist install flag:', flagErr ? flagErr.message : flagErr);
          });
        } catch (syncFlagErr) {
          console.debug('[DICTATION] Could not persist install flag:', syncFlagErr ? syncFlagErr.message : syncFlagErr);
        }
      }
    }
    sendDictationMessage(webview, {
      type: 'dictationStatus',
      status: status
    });
  }
  function onDictationPartial(text, delta) {
    sendDictationMessage(webview, {
      type: 'dictationPartial',
      text: text,
      delta: delta
    });
  }
  function onDictationFinal(text) {
    sendDictationMessage(webview, {
      type: 'dictationFinal',
      text: text
    });
  }
  function onDictationError(errorMessage) {
    sendDictationMessage(webview, {
      type: 'dictationError',
      error: errorMessage || 'Dictation error'
    });
  }

  try {
    if (isDictationActive()) {
      await stopDictationSession();
      return;
    }

    var storagePath = context && context.globalStorageUri && context.globalStorageUri.fsPath;
    if (!storagePath) {
      throw new Error('Dictation requires the extension global storage directory.');
    }

    await startDictationSession({
      cacheDir: path.join(storagePath, 'dictation-models'),
      langTag: langTag,
      onStatus: onDictationStatus,
      onPartial: onDictationPartial,
      onFinal: onDictationFinal,
      onError: onDictationError
    });
  } catch (err) {
    console.warn('[DICTATION] Startup failed after ' + (Date.now() - startupStartedAt) + 'ms:', err && err.message ? err.message : String(err));
    sendDictationMessage(webview, {
      type: 'dictationStatus',
      status: 'stopped'
    });
    sendDictationMessage(webview, {
      type: 'dictationError',
      error: err && err.message ? err.message : String(err)
    });
  }
}

export async function handleStopDictation(webview) {
  if (!isDictationActive()) {
    sendDictationMessage(webview, {
      type: 'dictationStatus',
      status: 'stopped'
    });
    return;
  }

  sendDictationMessage(webview, {
    type: 'dictationStatus',
    status: 'stopping'
  });
  try {
    await stopDictationSession();
  } catch (err) {
    sendDictationMessage(webview, {
      type: 'dictationStatus',
      status: 'stopped'
    });
    sendDictationMessage(webview, {
      type: 'dictationError',
      error: err && err.message ? err.message : String(err)
    });
  }
}
