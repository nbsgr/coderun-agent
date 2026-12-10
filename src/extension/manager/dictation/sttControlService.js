// sttControlService.js
// Manages STT runtime state queries, opt-in toggle, explicit consent model setup, and RAM unload.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as cf from '../../agents/config/config.js';
import * as av from '../../main/agentview-manager.js';
import * as dm from '../dictationManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// STT (SPEECH-TO-TEXT) STATE & LIFECYCLE CONTROL
// ==========================================

function findCachedInferenceManifest(dirPath, depthRemaining) {
  if (!dirPath || depthRemaining < 0) return false;
  try {
    if (fs.existsSync(path.join(dirPath, 'inference_model.json'))) {
      return true;
    }
    if (depthRemaining === 0 || !fs.existsSync(dirPath)) return false;
    var entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (!entry || !entry.isDirectory()) continue;
      if (findCachedInferenceManifest(path.join(dirPath, entry.name), depthRemaining - 1)) {
        return true;
      }
    }
  } catch (scanErr) {
    console.debug('[STT] Cache directory scan skipped:', scanErr ? scanErr.message : scanErr);
  }
  return false;
}

// Check on-disk cache existence cleanly without launching Foundry SDK runtime into RAM
export function isSttModelCachedOnDisk(extensionContext, configuredPath) {
  try {
    var storagePath = extensionContext && extensionContext.globalStorageUri && extensionContext.globalStorageUri.fsPath
      ? path.join(extensionContext.globalStorageUri.fsPath, 'dictation-models')
      : '';
    var locations = dm.resolveDictationLocations(storagePath, configuredPath !== undefined ? configuredPath : undefined, vscode);
    if (locations.modelPath && fs.existsSync(path.join(locations.modelPath, 'inference_model.json'))) {
      return true;
    }
    if (locations.cacheDir && findCachedInferenceManifest(locations.cacheDir, 3)) {
      return true;
    }
  } catch (chkErr) {
    console.debug('[STT] Model cache check skipped:', chkErr ? chkErr.message : chkErr);
  }
  return false;
}

export function getSttSettingsState(extensionContext) {
  var cfg = cf.getConfig();
  var enabled = cfg.enableStt === true;
  var preload = cfg.preloadDictationModel === true;
  var modelPath = cfg.dictationModelPath || '';
  var modelLoaded = dm.isDictationModelLoaded();
  var modelCached = modelLoaded || isSttModelCachedOnDisk(extensionContext, modelPath);
  return {
    enabled: enabled,
    preload: preload,
    modelPath: modelPath,
    modelCached: modelCached,
    modelLoaded: modelLoaded,
    active: dm.isDictationActive()
  };
}

export function sendSttState(webview, extensionContext) {
  var state = getSttSettingsState(extensionContext);
  var payload = {
    type: 'sttState',
    enabled: state.enabled,
    preload: state.preload,
    modelPath: state.modelPath,
    modelCached: state.modelCached,
    modelLoaded: state.modelLoaded,
    active: state.active
  };
  if (webview && typeof webview.postMessage === 'function') {
    wr.postWebviewMessage(webview, payload, '[STT]');
    return;
  }
  av.broadcastToAllWebviews(payload);
}

// Immediately stop active dictation and offload ASR model from RAM
export async function unloadSttRuntime() {
  try {
    if (dm.isDictationActive()) {
      await dm.stopDictationSession();
    }
  } catch (stopErr) {
    console.warn('[STT] Failed stopping active dictation before unload:', stopErr ? stopErr.message : stopErr);
  }
  try {
    await dm.disposeDictationRuntime();
  } catch (dispErr) {
    console.warn('[STT] Failed disposing speech runtime:', dispErr ? dispErr.message : dispErr);
  }
}

export async function toggleSttSetting(message, webview, extensionContext) {
  var cfg = cf.getConfig();
  var nextEnabled = (message && typeof message.enabled === 'boolean') ? message.enabled : (cfg.enableStt !== true);
  try {
    await cf.updateSetting('enableStt', nextEnabled, vscode.ConfigurationTarget.Global);
  } catch (err) {
    console.error('[STT] Failed saving enableStt setting:', err ? err.message : err);
  }
  if (!nextEnabled) {
    await unloadSttRuntime();
  }
  sendSttState(null, extensionContext);
  if (webview && typeof webview.postMessage === 'function' && av.getAllActiveWebviews().indexOf(webview) === -1) {
    sendSttState(webview, extensionContext);
  }
}

// Explicit user-triggered download & folder consent from Settings UI
export async function prepareSttModelWithConsent(webview, extensionContext, options) {
  options = options || {};
  var storagePath = extensionContext && extensionContext.globalStorageUri && extensionContext.globalStorageUri.fsPath;
  if (!storagePath) {
    wr.postWebviewMessage(webview, { type: 'dictationError', error: 'Speech storage requires an initialized extension context.' }, '[STT]');
    return { ready: false, reason: 'no_storage_uri' };
  }
  try {
    var defaultCacheDir = path.join(storagePath, 'dictation-models');
    var prep = await dm.prepareDictationModelInteractive({
      cacheDir: defaultCacheDir,
      vscodeApi: options.vscodeApi || vscode,
      sdkLoader: options.sdkLoader,
      promptFn: options.promptFn,
      folderPickerFn: options.folderPickerFn,
      progressFn: options.progressFn,
      configUpdaterFn: options.configUpdaterFn,
      allowDownload: true
    });
    if (prep && prep.loaded && cf.getConfig().enableStt !== true) {
      await unloadSttRuntime();
    }
    sendSttState(null, extensionContext);
    if (webview && typeof webview.postMessage === 'function' && av.getAllActiveWebviews().indexOf(webview) === -1) {
      sendSttState(webview, extensionContext);
    }
    return prep;
  } catch (err) {
    var errMsg = err && err.message ? err.message : String(err);
    console.error('[STT] Explicit model download failed:', errMsg);
    wr.postWebviewMessage(webview, { type: 'dictationError', error: errMsg }, '[STT]');
    sendSttState(webview, extensionContext);
    return { ready: false, error: errMsg };
  }
}
