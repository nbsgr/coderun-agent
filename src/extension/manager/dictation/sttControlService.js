// sttControlService.js
// Manages STT runtime state queries, opt-in toggle, explicit consent model setup, and RAM unload.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { tinyStartupInfo } from './tinyRuntime.js';
import { tinyCached } from './tinyAssets.js';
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
export function isSttModelCachedOnDisk(extensionContext, configuredPath, engine) {
  try {
    var storagePath = extensionContext && extensionContext.globalStorageUri && extensionContext.globalStorageUri.fsPath
      ? path.join(extensionContext.globalStorageUri.fsPath, 'dictation-models')
      : '';
    var locations = dm.resolveDictationLocations(storagePath, configuredPath !== undefined ? configuredPath : undefined, vscode);
    if (engine === 'tinyasr') return Boolean(locations.cacheDir && tinyCached(path.join(locations.cacheDir, 'tinyasr')));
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
  var engine = cfg.dictationEngine || 'tinyasr';
  var modelLoaded = dm.isDictationModelLoaded(engine);
  var modelCached = modelLoaded || isSttModelCachedOnDisk(extensionContext, modelPath, engine);
  return {
    engine: engine,
    languages: engine === 'tinyasr' ? tinyStartupInfo()?.languages : undefined,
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
    engine: state.engine,
    languages: state.languages,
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

// Offer setup once, without starting the recorder or blocking activation.
export async function offerVoiceSetup(context, options = {}) {
  var state = context.globalState;
  var key = 'coderun.voiceSetupOffered';
  if (!state?.get || !state.update || state.get(key) || !context.globalStorageUri?.fsPath) return;
  await state.update(key, true);
  var result = await dm.prepareDictationModelInteractive({
    ...options,
    firstUse: true,
    cacheDir: path.join(context.globalStorageUri.fsPath, 'dictation-models')
  });
  if (!result.ready) return result;
  var api = options.vscodeApi || vscode;
  try {
    await api.workspace.getConfiguration('coderun').update('enableStt', true, api.ConfigurationTarget.Global);
    cf.invalidateCache();
  } finally {
    var cfg = api.workspace.getConfiguration('coderun');
    if (!cfg.get('preloadDictationModel', true) || cfg.get('dictationEngine', 'tinyasr') === 'nemotron' || !cfg.get('enableStt', false)) await unloadSttRuntime();
    sendSttState(null, context);
  }
  return result;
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
    if (options.engine === 'tinyasr' || options.engine === 'nemotron') {
      await cf.updateSettings({ dictationEngine: options.engine, enableStt: true }, vscode.ConfigurationTarget.Global);
    }
    var defaultCacheDir = path.join(storagePath, 'dictation-models');
    var prep = await dm.prepareDictationModelInteractive({
      cacheDir: defaultCacheDir,
      engine: options.engine,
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
