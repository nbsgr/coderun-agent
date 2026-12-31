// dictationCoordinator.js
// Coordinates dictation preflight model preparation, streaming capture, and stop transitions.
// Pure functions, traditional function declarations only.

import * as path from 'node:path';
import { selectedEngine } from './speechEngine.js';
import * as dm from '../dictationManager.js';
import * as cf from '../../agents/config/config.js';
import * as sc from './sttControlService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// DICTATION SESSION COORDINATOR
// ==========================================

var requestVersion = 0;

export function cancelPendingDictation() {
  requestVersion++;
}

function isSttEnabledForRequest(options) {
  if (options && options.forceEnableStt === true) return true;
  if (options && options.vscodeApi && options.vscodeApi.workspace && typeof options.vscodeApi.workspace.getConfiguration === 'function') {
    var apiCfg = options.vscodeApi.workspace.getConfiguration('coderun');
    if (apiCfg && typeof apiCfg.get === 'function') {
      return apiCfg.get('enableStt', false) === true;
    }
  }
  return cf.getConfig().enableStt === true;
}

export async function startDictationCoordinator(message, webview, context, options) {
  options = options || {};
  var version = ++requestVersion;
  var engine = selectedEngine(options);
  var langTag = message?.langTag;
  var startupStartedAt = Date.now();
  var readyLogged = false;

  if (!isSttEnabledForRequest(options)) {
    wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopped' }, '[DICTATION]');
    wr.postWebviewMessage(webview, { type: 'dictationError', error: 'Speech-to-Text (STT) is disabled. Enable it in Settings first.' }, '[DICTATION]');
    return;
  }

  function onDictationStatus(status) {
    if (status === 'listening' && !readyLogged) {
      readyLogged = true;
      console.log('[DICTATION] Capture ready after ' + (Date.now() - startupStartedAt) + 'ms.');
      if (context && context.globalState && typeof context.globalState.get === 'function' && !context.globalState.get(dm.DICTATION_INSTALL_INIT_KEY, false)) {
        try {
          Promise.resolve(context.globalState.update(dm.DICTATION_INSTALL_INIT_KEY, true)).catch(function onFlagErr(flagErr) {
            console.debug('[DICTATION] Could not persist install flag:', flagErr ? flagErr.message : flagErr);
          });
        } catch (syncFlagErr) {
          console.debug('[DICTATION] Could not persist install flag:', syncFlagErr ? syncFlagErr.message : syncFlagErr);
        }
      }
      sc.sendSttState(webview, context);
    }
    wr.postWebviewMessage(webview, { type: 'dictationStatus', status: status }, '[DICTATION]');
  }
  function onDictationPartial(text, delta) {
    wr.postWebviewMessage(webview, { type: 'dictationPartial', text: text, delta: delta }, '[DICTATION]');
  }
  function onDictationFinal(text) {
    wr.postWebviewMessage(webview, { type: 'dictationFinal', text: text }, '[DICTATION]');
  }
  function onDictationError(errorMessage) {
    wr.postWebviewMessage(webview, { type: 'dictationError', error: errorMessage || 'Dictation error' }, '[DICTATION]');
  }

  try {
    if (dm.isDictationActive()) {
      await dm.stopDictationSession();
      return;
    }
    var storagePath = context && context.globalStorageUri && context.globalStorageUri.fsPath;
    if (!storagePath) {
      throw new Error('Dictation requires the extension global storage directory.');
    }
    var defaultCacheDir = path.join(storagePath, 'dictation-models');
    var prep = await dm.prepareDictationModelInteractive({
      cacheDir: defaultCacheDir,
      loadIfReady: false,
      vscodeApi: options.vscodeApi,
      engine: engine,
      sdkLoader: options.sdkLoader,
      onStatus: onDictationStatus,
      promptFn: options.promptFn,
      folderPickerFn: options.folderPickerFn,
      progressFn: options.progressFn,
      configUpdaterFn: options.configUpdaterFn,
      allowDownload: options.allowDownload
    });

    if (version !== requestVersion) return;
    if (!prep || !prep.ready) {
      wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopped' }, '[DICTATION]');
      if (prep && prep.reason !== 'download_declined') {
        wr.postWebviewMessage(webview, { type: 'dictationError', error: 'Speech recognition model is not available.' }, '[DICTATION]');
      }
      return;
    }

    if (context && context.globalState && typeof context.globalState.update === 'function') {
      try {
        await context.globalState.update(dm.DICTATION_INSTALL_INIT_KEY, true);
      } catch (flagErr) {
        console.warn('[DICTATION] Could not persist initialization flag:', flagErr ? flagErr.message : flagErr);
      }
    }

    if (version !== requestVersion || !isSttEnabledForRequest(options)) return;
    await dm.startDictationSession({
      cacheDir: prep.locations.cacheDir,
      modelPath: prep.locations.modelPath,
      engine: engine,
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
    wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopped' }, '[DICTATION]');
    wr.postWebviewMessage(webview, { type: 'dictationError', error: err && err.message ? err.message : String(err) }, '[DICTATION]');
  }
}

export async function stopDictationCoordinator(webview) {
  cancelPendingDictation();
  if (!dm.isDictationActive()) {
    wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopped' }, '[DICTATION]');
    return;
  }
  wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopping' }, '[DICTATION]');
  try {
    await dm.stopDictationSession();
  } catch (err) {
    wr.postWebviewMessage(webview, { type: 'dictationStatus', status: 'stopped' }, '[DICTATION]');
    wr.postWebviewMessage(webview, { type: 'dictationError', error: err && err.message ? err.message : String(err) }, '[DICTATION]');
  }
}
