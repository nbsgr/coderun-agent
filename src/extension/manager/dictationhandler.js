// dictationhandler.js
// Handler coordinating Webview dictation requests with dictationManager.
// Strict traditional function declarations only.

import * as path from 'node:path';
import {
  DICTATION_INSTALL_INIT_KEY,
  prepareDictationModelInteractive,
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

export async function handleStartDictation(message, webview, context, options) {
  options = options || {};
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

    var defaultCacheDir = path.join(storagePath, 'dictation-models');
    var prep = await prepareDictationModelInteractive({
      cacheDir: defaultCacheDir,
      loadIfReady: false,
      vscodeApi: options.vscodeApi,
      sdkLoader: options.sdkLoader,
      onStatus: onDictationStatus,
      promptFn: options.promptFn,
      folderPickerFn: options.folderPickerFn,
      progressFn: options.progressFn,
      configUpdaterFn: options.configUpdaterFn,
      allowDownload: options.allowDownload
    });

    if (!prep || !prep.ready) {
      sendDictationMessage(webview, {
        type: 'dictationStatus',
        status: 'stopped'
      });
      if (prep && prep.reason !== 'download_declined') {
        sendDictationMessage(webview, {
          type: 'dictationError',
          error: 'Speech recognition model is not available.'
        });
      }
      return;
    }

    if (context && context.globalState && typeof context.globalState.update === 'function') {
      try {
        await context.globalState.update(DICTATION_INSTALL_INIT_KEY, true);
      } catch (flagErr) {
        console.warn('[DICTATION] Could not persist initialization flag:', flagErr ? flagErr.message : flagErr);
      }
    }

    await startDictationSession({
      cacheDir: prep.locations.cacheDir,
      modelPath: prep.locations.modelPath,
      sdkLoader: options.sdkLoader,
      recorderFactory: options.recorderFactory,
      vscodeApi: options.vscodeApi,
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
