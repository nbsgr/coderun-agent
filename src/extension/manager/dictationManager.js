// On-device streaming ASR manager using Foundry Local and native audio capture.
// Strict traditional function declarations only. Zero classes or arrow functions.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import * as vscode from 'vscode';

var require = createRequire(import.meta.url);

var MODEL_ALIAS = 'nemotron-3.5-asr-streaming-0.6b';
var MODEL_VARIANT = MODEL_ALIAS + '-generic-cpu';
var MODEL_TASK = 'automatic-speech-recognition';
var DEFAULT_SAMPLE_RATE = 16000;
var MAX_PENDING_AUDIO_BYTES = 64 * 1024 * 1024;
var MODEL_APP_NAME = 'CodeRunAgent';
var DICTATION_INSTALL_INIT_KEY = 'coderun.dictationModelInitialized';
export { DICTATION_INSTALL_INIT_KEY };

var foundryManager = null;
var foundryModel = null;
var foundryModelPath = '';
var foundryCacheDir = '';
var foundryModelPromise = null;
var activeSession = null;
var startingSession = null;

function quietStatusNoop() {}

export function createTranscriptState() {
  return {
    finalizedText: '',
    partialText: ''
  };
}

function joinTranscriptParts(left, right) {
  if (!left) return right;
  if (!right) return left;
  if (/\s$/.test(left) || /^\s/.test(right)) return left + right;
  return left + ' ' + right;
}

function getCumulativeTranscript(state) {
  return joinTranscriptParts(state.finalizedText, state.partialText);
}

export function applyTranscriptionResult(state, result) {
  var content = result && Array.isArray(result.content) ? result.content[0] : null;
  var text = content ? String(content.text || content.transcript || '') : '';

  if (result && result.is_final) {
    var finalText = text.trim();
    if (finalText) {
      state.finalizedText = joinTranscriptParts(state.finalizedText, finalText);
    }
    state.partialText = '';
    return {
      text: getCumulativeTranscript(state),
      delta: finalText,
      isFinal: true
    };
  }

  state.partialText += text;
  return {
    text: getCumulativeTranscript(state),
    delta: text,
    isFinal: false
  };
}

function resolveConfiguredModelDir(vscodeApi) {
  var api = vscodeApi || vscode;
  var configuration = api && api.workspace && typeof api.workspace.getConfiguration === 'function'
    ? api.workspace.getConfiguration('coderun')
    : null;
  if (!configuration || typeof configuration.get !== 'function') {
    return '';
  }
  return String(configuration.get('dictationModelPath', '') || '').trim();
}

function getCopilotDefaultModelDir() {
  var appData = process.env.APPDATA || '';
  if (!appData) {
    return '';
  }
  var defaultPath = path.join(
    appData,
    'Code',
    'chatDictationModels',
    'Microsoft',
    MODEL_VARIANT + '-3',
    'v3'
  );
  if (fs.existsSync(path.join(defaultPath, 'inference_model.json'))) {
    return defaultPath;
  }
  return '';
}

export function resolveDictationLocations(defaultCacheDir, configuredPathOverride, vscodeApi) {
  var fallbackCache = defaultCacheDir ? path.resolve(String(defaultCacheDir)) : '';
  if (configuredPathOverride === '') {
    return {
      cacheDir: fallbackCache,
      modelPath: '',
      customCachePath: ''
    };
  }
  var rawOverride = configuredPathOverride !== undefined && configuredPathOverride !== null
    ? String(configuredPathOverride).trim()
    : '';
  var configuredPath = rawOverride || resolveConfiguredModelDir(vscodeApi);

  if (configuredPath) {
    var resolvedPath = path.resolve(configuredPath);
    if (fs.existsSync(path.join(resolvedPath, 'inference_model.json'))) {
      return {
        cacheDir: fallbackCache,
        modelPath: resolvedPath,
        customCachePath: ''
      };
    }
    return {
      cacheDir: resolvedPath,
      modelPath: '',
      customCachePath: resolvedPath
    };
  }

  return {
    cacheDir: fallbackCache,
    modelPath: getCopilotDefaultModelDir(),
    customCachePath: ''
  };
}

function readLocalModelId(modelPath) {
  var metadataPath = path.join(modelPath, 'inference_model.json');
  if (!fs.existsSync(metadataPath)) {
    throw new Error('Nemotron model metadata is missing: ' + metadataPath);
  }

  var metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  var modelId = metadata && typeof metadata.Name === 'string' ? metadata.Name : '';
  var expectedPrefix = MODEL_VARIANT + ':';
  var version = modelId.indexOf(expectedPrefix) === 0 ? modelId.slice(expectedPrefix.length) : '';

  if (!/^[1-9]\d*$/.test(version)) {
    throw new Error('The configured model is not a supported Nemotron 3.5 ASR CPU model.');
  }
  return modelId;
}

async function registerLocalModel(sdk, manager, modelPath) {
  var modelId = readLocalModelId(modelPath);
  var catalog = manager.getCatalog(sdk.CatalogType.Local);
  var models = await catalog.getModels();
  var i;

  for (i = 0; i < models.length; i++) {
    if (models[i].id !== modelId) continue;
    if (path.resolve(models[i].path) === path.resolve(modelPath)) {
      return models[i];
    }
    await catalog.unregisterModel(models[i].id);
    break;
  }

  var metadata = new sdk.MutableModelInfo();
  metadata.setStringProperty(sdk.ModelInfoStringProperty.Task, MODEL_TASK);
  metadata.setStringProperty(sdk.ModelInfoStringProperty.ModelType, 'onnxmodel');
  try {
    return await catalog.registerModel(modelPath, modelId, metadata);
  } finally {
    metadata.dispose();
  }
}

function selectCachedModelVariant(model) {
  if (!model) return;
  var variants = Array.isArray(model.variants) ? model.variants : [];
  var i;

  for (i = 0; i < variants.length; i++) {
    if (variants[i].isCached && variants[i].id.indexOf('-generic-cpu:') >= 0) {
      model.selectVariant(variants[i]);
      return;
    }
  }
  for (i = 0; i < variants.length; i++) {
    if (variants[i].isCached) {
      model.selectVariant(variants[i]);
      return;
    }
  }
}

async function resetFoundryManagerRuntime() {
  var model = foundryModel;
  var manager = foundryManager;
  foundryModel = null;
  foundryModelPath = '';
  foundryManager = null;
  foundryCacheDir = '';

  if (model) {
    try {
      if (await model.isLoaded()) {
        await model.unload();
      }
    } catch (unloadErr) {
      console.warn('[DICTATION] Could not unload previous model during cache switch:', unloadErr ? unloadErr.message : unloadErr);
    }
  }
  if (manager) {
    try {
      manager.dispose();
    } catch (disposeErr) {
      console.warn('[DICTATION] Could not dispose previous Foundry manager:', disposeErr ? disposeErr.message : disposeErr);
    }
  }
}

async function resolveSdkModule(options) {
  if (options && typeof options.sdkLoader === 'function') {
    return await options.sdkLoader();
  }
  return await import('foundry-local-sdk');
}

async function getOrCreateFoundryManager(sdk, cacheDir) {
  if (foundryManager && foundryCacheDir !== cacheDir) {
    await resetFoundryManagerRuntime();
  }
  if (!foundryManager) {
    if (cacheDir) {
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
      } catch (mkdirErr) {
        console.warn('[DICTATION] Could not pre-create cache directory:', mkdirErr ? mkdirErr.message : mkdirErr);
      }
    }
    foundryManager = await sdk.FoundryLocalManager.createAsync({
      appName: MODEL_APP_NAME,
      appDataDir: path.join(cacheDir, 'app-data'),
      modelCacheDir: cacheDir,
      logLevel: 'warn',
      disableNonessentialTelemetry: true
    });
    foundryCacheDir = cacheDir;
  }
  return foundryManager;
}

async function checkDictationModelAvailable(cacheDir, modelPath, options) {
  if (modelPath && fs.existsSync(path.join(modelPath, 'inference_model.json'))) {
    return { available: true, model: null };
  }
  var sdk = await resolveSdkModule(options);
  var manager = await getOrCreateFoundryManager(sdk, cacheDir);
  var catalogModel = await manager.catalog.getModel(MODEL_ALIAS);
  selectCachedModelVariant(catalogModel);
  return {
    available: Boolean(catalogModel && catalogModel.isCached),
    model: catalogModel
  };
}

async function loadFoundryModel(cacheDir, modelPath, onStatus, options) {
  options = options || {};
  var allowDownload = options.allowDownload !== false;
  var sdk = await resolveSdkModule(options);
  var manager = await getOrCreateFoundryManager(sdk, cacheDir);

  var model;
  if (modelPath) {
    model = await registerLocalModel(sdk, manager, modelPath);
  } else {
    model = await manager.catalog.getModel(MODEL_ALIAS);
    if (!model) {
      throw new Error('Speech recognition model "' + MODEL_ALIAS + '" was not found in the Foundry catalog.');
    }
    selectCachedModelVariant(model);
    if (!model.isCached) {
      if (!allowDownload) {
        return null;
      }
      onStatus('loading');
      await model.download();
    }
  }

  onStatus('loading');
  await model.load();
  foundryModel = model;
  foundryModelPath = modelPath;
  return model;
}

async function ensureFoundryModel(cacheDir, modelPath, onStatus, options) {
  options = options || {};
  if (foundryModel && foundryCacheDir === cacheDir && foundryModelPath === modelPath) {
    var stillLoaded = false;
    try {
      stillLoaded = Boolean(await foundryModel.isLoaded());
    } catch (checkErr) {
      console.warn('[DICTATION] Model liveness check failed; reloading:', checkErr ? checkErr.message : checkErr);
      stillLoaded = false;
    }
    if (stillLoaded) {
      return foundryModel;
    }
    foundryModel = null;
    foundryModelPath = '';
  }

  if (foundryModelPromise) {
    var inFlightModel = await foundryModelPromise;
    if (inFlightModel || options.allowDownload === false) {
      if (!inFlightModel || (foundryCacheDir === cacheDir && foundryModelPath === modelPath)) {
        return inFlightModel;
      }
    }
  }

  if (foundryModel) {
    var wasLoaded = await foundryModel.isLoaded();
    if (wasLoaded) {
      await foundryModel.unload();
    }
    foundryModel = null;
    foundryModelPath = '';
  }

  foundryModelPromise = loadFoundryModel(cacheDir, modelPath, onStatus, options);
  var modelPromise = foundryModelPromise;
  try {
    return await modelPromise;
  } finally {
    if (foundryModelPromise === modelPromise) {
      foundryModelPromise = null;
    }
  }
}

function normalizeError(error) {
  return error instanceof Error ? error : new Error(String(error));
}

function reportSessionError(state, error) {
  if (!state.failure) {
    state.failure = normalizeError(error);
  }
  state.captureStopped = true;
  if (!state.errorReported) {
    state.errorReported = true;
    state.onError(state.failure.message);
    state.onStatus('error');
  }
}

function stopRecorder(state) {
  if (state.recorderStopped) return;
  state.recorderStopped = true;
  state.recorder.stop();
}

async function releaseSessionResources(state) {
  var session = state.session;
  var audioClient = state.audioClient;
  state.session = null;
  state.audioClient = null;

  try {
    if (session) {
      await session.dispose();
    }
  } finally {
    if (audioClient) {
      audioClient.dispose();
    }
  }
}

async function failSession(state, error) {
  reportSessionError(state, error);
  if (state.stopPromise) return;
  if (state.cleanupPromise) return state.cleanupPromise;
  try {
    stopRecorder(state);
  } catch (stopError) {
    console.warn('[CODERUN ASR] Failed to stop microphone after dictation error:', stopError.message);
  }
  state.cleanupPromise = cleanupFailedSession(state);
  try {
    await state.cleanupPromise;
  } finally {
    if (activeSession === state) {
      activeSession = null;
    }
  }
}

async function cleanupFailedSession(state) {
  if (state.openPromise) {
    try {
      await state.openPromise;
    } catch (openError) {
      // The initiating failure is already reported; continue releasing resources.
    }
  }
  await releaseSessionResources(state);
}

function handleSessionFailure(state, error) {
  failSession(state, error).catch(function onDictationCleanupError(cleanupError) {
    console.error('[CODERUN ASR] Failed to release dictation session:', cleanupError.message);
  });
}

function enqueueAudioChunk(state, session, chunk) {
  var appendPromise = state.appendChain.then(function appendAudioChunk() {
    if (state.failure || state.session !== session) return;
    return session.append(chunk);
  });
  state.appendChain = appendPromise.catch(function onAudioAppendError(error) {
    handleSessionFailure(state, error);
  });
}

function copyPcmChunk(samples) {
  if (!(samples instanceof Int16Array)) {
    throw new Error('Microphone capture returned audio in an unsupported sample format.');
  }
  var source = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  var copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy;
}

function handleAudioSamples(state, error, samples) {
  if (state.captureStopped || state.failure) return;
  if (error) {
    handleSessionFailure(state, error);
    return;
  }
  if (!samples || samples.length === 0) return;

  try {
    var chunk = copyPcmChunk(samples);
    if (state.session) {
      enqueueAudioChunk(state, state.session, chunk);
      return;
    }

    state.pendingAudioBytes += chunk.byteLength;
    if (state.pendingAudioBytes > MAX_PENDING_AUDIO_BYTES) {
      throw new Error('Dictation model is still loading; buffered microphone audio limit was reached.');
    }
    state.pendingChunks.push(chunk);
  } catch (captureError) {
    handleSessionFailure(state, captureError);
  }
}

function cumulativeTextFromResult(state, result) {
  var update = applyTranscriptionResult(state.transcript, result);
  if (update.text) {
    state.onPartial(update.text, update.delta);
    state.onStatus(update.isFinal ? 'listening' : 'recognizing');
  }
}

async function consumeSession(state, session) {
  try {
    for await (var result of session.getStream()) {
      if (state.failure) break;
      cumulativeTextFromResult(state, result);
    }
  } catch (streamError) {
    await failSession(state, streamError);
  }
}

function appendPendingAudio(state, session) {
  var pendingChunks = state.pendingChunks;
  state.pendingChunks = [];
  state.pendingAudioBytes = 0;
  var i;

  for (i = 0; i < pendingChunks.length; i++) {
    enqueueAudioChunk(state, session, pendingChunks[i]);
  }
}

async function openTranscriptionSession(state) {
  var model = await ensureFoundryModel(state.cacheDir, state.modelPath, state.onStatus, {
    allowDownload: true,
    sdkLoader: state.sdkLoader
  });
  if (state.failure || (state.captureStopped && state.pendingChunks.length === 0)) {
    return;
  }
  if (!model) {
    throw new Error('Nemotron speech recognition model could not be loaded.');
  }

  var audioClient = model.createAudioClient();
  state.audioClient = audioClient;
  audioClient.settings.language = state.language;
  var session = audioClient.createLiveTranscriptionSession();
  state.session = session;
  session.settings.sampleRate = DEFAULT_SAMPLE_RATE;
  session.settings.channels = 1;
  session.settings.bitsPerSample = 16;
  session.settings.language = state.language;
  await session.start();

  if (state.failure) {
    await releaseSessionResources(state);
    return;
  }

  state.consumePromise = consumeSession(state, session);
  appendPendingAudio(state, session);
  if (!state.captureStopped) {
    state.onStatus('listening');
  }
}

async function finishSession(state) {
  try {
    if (state.openPromise) {
      await state.openPromise;
    }
    if (state.failure) {
      throw state.failure;
    }

    if (state.session) {
      await state.appendChain;
      if (state.failure) {
        throw state.failure;
      }
      await state.session.stop();
      if (state.consumePromise) {
        await state.consumePromise;
      }
      if (state.failure) {
        throw state.failure;
      }
    }

    await releaseSessionResources(state);
    state.onFinal(getCumulativeTranscript(state.transcript).trim());
    state.onStatus('stopped');
  } catch (finishError) {
    reportSessionError(state, finishError);
    try {
      await releaseSessionResources(state);
    } catch (cleanupError) {
      console.error('[CODERUN ASR] Failed to release dictation session:', cleanupError.message);
    }
  } finally {
    if (activeSession === state) {
      activeSession = null;
    }
  }
}

async function beginDictationSession(options) {
  var recorder = options.recorderFactory
    ? options.recorderFactory()
    : new (require('@kstonekuan/audio-capture')).Recorder();
  var resolvedLocations = resolveDictationLocations(options.cacheDir, options.modelPath, options.vscodeApi);
  var effectiveCacheDir = options.cacheDir ? path.resolve(String(options.cacheDir)) : resolvedLocations.cacheDir;
  var effectiveModelPath = options.modelPath !== undefined ? String(options.modelPath || '') : resolvedLocations.modelPath;
  if (!options.modelPath && resolvedLocations.customCachePath) {
    effectiveCacheDir = resolvedLocations.customCachePath;
  }
  var state = {
    recorder: recorder,
    cacheDir: effectiveCacheDir,
    modelPath: effectiveModelPath,
    sdkLoader: options.sdkLoader || null,
    language: String(options.langTag || 'en-US').replace(/^</, '').replace(/>$/, ''),
    onStatus: options.onStatus,
    onPartial: options.onPartial,
    onFinal: options.onFinal,
    onError: options.onError,
    transcript: createTranscriptState(),
    pendingChunks: [],
    pendingAudioBytes: 0,
    appendChain: Promise.resolve(),
    openPromise: null,
    consumePromise: null,
    stopPromise: null,
    cleanupPromise: null,
    session: null,
    audioClient: null,
    captureStopped: false,
    recorderStopped: false,
    errorReported: false,
    failure: null
  };

  activeSession = state;
  state.onStatus('loading');
  try {
    recorder.start(function onCapturedAudio(error, samples) {
      handleAudioSamples(state, error, samples);
    });
  } catch (startError) {
    activeSession = null;
    throw startError;
  }

  if (state.failure) {
    state.openPromise = Promise.resolve();
  } else {
    state.openPromise = openTranscriptionSession(state);
    state.openPromise.catch(function onSessionOpenError(openError) {
      handleSessionFailure(state, openError);
    });
  }
  return state;
}

export async function startDictationSession(options) {
  options = options || {};
  function noopStatus() {}
  function noopPartial() {}
  function noopFinal() {}
  function noopError() {}

  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : noopStatus;
  var onPartial = typeof options.onPartial === 'function' ? options.onPartial : noopPartial;
  var onFinal = typeof options.onFinal === 'function' ? options.onFinal : noopFinal;
  var onError = typeof options.onError === 'function' ? options.onError : noopError;
  var cacheDir = String(options.cacheDir || '').trim();

  if (!cacheDir) {
    throw new Error('Dictation requires the extension global storage directory.');
  }
  cacheDir = path.resolve(cacheDir);

  if (startingSession) {
    return startingSession;
  }

  async function runSerializedStart() {
    if (activeSession) {
      await stopDictationSession();
    }
    return await beginDictationSession({
      cacheDir: cacheDir,
      modelPath: options.modelPath,
      sdkLoader: options.sdkLoader,
      recorderFactory: options.recorderFactory,
      langTag: options.langTag,
      onStatus: onStatus,
      onPartial: onPartial,
      onFinal: onFinal,
      onError: onError
    });
  }

  var startPromise = runSerializedStart();
  startingSession = startPromise;
  try {
    return await startPromise;
  } finally {
    if (startingSession === startPromise) {
      startingSession = null;
    }
  }
}

export async function stopDictationSession() {
  var state = activeSession;
  if (!state) return;

  state.captureStopped = true;
  if (state.cleanupPromise) {
    await state.cleanupPromise;
    return;
  }
  try {
    stopRecorder(state);
  } catch (stopError) {
    reportSessionError(state, stopError);
  }

  if (!state.stopPromise) {
    state.stopPromise = finishSession(state);
  }
  await state.stopPromise;
}

export function isDictationActive() {
  return Boolean(activeSession || startingSession);
}

export function isDictationModelLoaded() {
  return Boolean(foundryModel);
}

async function promptDownloadChoice(vscodeApi, options) {
  var message = 'CodeRun can download the offline Nemotron 3.5 speech recognition model (~600 MB) for on-device dictation.';
  var buttons = ['Download (Default)', 'Choose Folder & Download', 'Not Now'];
  if (options && typeof options.promptFn === 'function') {
    return await options.promptFn(message, buttons);
  }
  if (vscodeApi && vscodeApi.window && typeof vscodeApi.window.showInformationMessage === 'function') {
    return await vscodeApi.window.showInformationMessage(message, 'Download (Default)', 'Choose Folder & Download', 'Not Now');
  }
  return '';
}

async function promptFolderSelection(defaultCacheDir, vscodeApi, options) {
  var dialogOptions = {
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: 'Select Speech Model Folder',
    title: 'Choose Folder for Nemotron 3.5 Speech Model'
  };
  if (defaultCacheDir && fs.existsSync(defaultCacheDir) && vscodeApi && vscodeApi.Uri && typeof vscodeApi.Uri.file === 'function') {
    dialogOptions.defaultUri = vscodeApi.Uri.file(defaultCacheDir);
  }
  if (options && typeof options.folderPickerFn === 'function') {
    return await options.folderPickerFn(dialogOptions);
  }
  if (vscodeApi && vscodeApi.window && typeof vscodeApi.window.showOpenDialog === 'function') {
    return await vscodeApi.window.showOpenDialog(dialogOptions);
  }
  return null;
}

async function persistConfiguredModelPath(folderPath, vscodeApi, options) {
  if (options && typeof options.configUpdaterFn === 'function') {
    await options.configUpdaterFn(folderPath);
    return;
  }
  if (vscodeApi && vscodeApi.workspace && typeof vscodeApi.workspace.getConfiguration === 'function') {
    var cfg = vscodeApi.workspace.getConfiguration('coderun');
    if (cfg && typeof cfg.update === 'function') {
      var target = vscodeApi.ConfigurationTarget && vscodeApi.ConfigurationTarget.Global !== undefined
        ? vscodeApi.ConfigurationTarget.Global
        : true;
      await cfg.update('dictationModelPath', folderPath, target);
    }
  }
}

export async function requestDownloadPermissionAndFolder(defaultCacheDir, currentCustomPath, vscodeApi, options) {
  var choice = await promptDownloadChoice(vscodeApi, options);
  if (!choice || choice === 'Not Now') {
    return {
      approved: false,
      choice: choice || 'Not Now',
      locations: resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
    };
  }

  if (choice === 'Choose Folder & Download') {
    var picked = await promptFolderSelection(defaultCacheDir, vscodeApi, options);
    var firstEntry = Array.isArray(picked) && picked.length > 0 ? picked[0] : null;
    var rawFolder = firstEntry
      ? (firstEntry.fsPath || firstEntry.path || (typeof firstEntry === 'string' ? firstEntry : ''))
      : '';
    if (!rawFolder) {
      return {
        approved: false,
        choice: 'cancelled_folder_picker',
        locations: resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
      };
    }
    var chosenFolder = path.resolve(String(rawFolder));
    await persistConfiguredModelPath(chosenFolder, vscodeApi, options);
    return {
      approved: true,
      choice: choice,
      locations: resolveDictationLocations(defaultCacheDir, chosenFolder, vscodeApi)
    };
  }

  return {
    approved: true,
    choice: choice,
    locations: resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
  };
}

async function runWithDownloadProgress(vscodeApi, options, taskFn) {
  var progressLocation = (vscodeApi && vscodeApi.ProgressLocation && vscodeApi.ProgressLocation.Notification !== undefined)
    ? vscodeApi.ProgressLocation.Notification
    : 15;
  var progressOptions = {
    location: progressLocation,
    title: 'Downloading Nemotron 3.5 speech recognition model (~600 MB)...',
    cancellable: false
  };
  if (options && typeof options.progressFn === 'function') {
    return await options.progressFn(progressOptions, taskFn);
  }
  if (vscodeApi && vscodeApi.window && typeof vscodeApi.window.withProgress === 'function') {
    return await vscodeApi.window.withProgress(progressOptions, taskFn);
  }
  return await taskFn();
}

export async function prepareDictationModelInteractive(options) {
  options = options || {};
  var vscodeApi = options.vscodeApi || vscode;
  var defaultCacheDir = options.cacheDir ? path.resolve(String(options.cacheDir)) : '';
  if (!defaultCacheDir) {
    throw new Error('Dictation requires the extension global storage directory.');
  }

  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : quietStatusNoop;
  var locations = resolveDictationLocations(defaultCacheDir, options.modelPath, vscodeApi);
  var availability = await checkDictationModelAvailable(locations.cacheDir, locations.modelPath, options);

  if (availability.available) {
    if (options.loadIfReady === false) {
      return {
        ready: true,
        loaded: isDictationModelLoaded(),
        downloaded: false,
        reason: 'cached_ready',
        locations: locations,
        model: availability.model
      };
    }
    var existingModel = await ensureFoundryModel(locations.cacheDir, locations.modelPath, onStatus, {
      allowDownload: false,
      sdkLoader: options.sdkLoader
    });
    return {
      ready: Boolean(existingModel),
      loaded: Boolean(existingModel),
      downloaded: false,
      reason: existingModel ? 'loaded_from_cache' : 'model_not_cached',
      locations: locations,
      model: existingModel
    };
  }

  if (options.allowDownload === false) {
    return {
      ready: false,
      loaded: false,
      downloaded: false,
      reason: 'model_not_cached',
      locations: locations,
      model: null
    };
  }

  var consent = await requestDownloadPermissionAndFolder(defaultCacheDir, locations.customCachePath, vscodeApi, options);
  if (!consent.approved) {
    return {
      ready: false,
      loaded: false,
      downloaded: false,
      reason: 'download_declined',
      choice: consent.choice,
      locations: consent.locations,
      model: null
    };
  }

  async function performDownloadTask() {
    return await ensureFoundryModel(consent.locations.cacheDir, consent.locations.modelPath, onStatus, {
      allowDownload: true,
      sdkLoader: options.sdkLoader
    });
  }

  var downloadedModel = await runWithDownloadProgress(vscodeApi, options, performDownloadTask);
  return {
    ready: Boolean(downloadedModel),
    loaded: Boolean(downloadedModel),
    downloaded: Boolean(downloadedModel),
    reason: downloadedModel ? 'downloaded_and_loaded' : 'download_failed',
    locations: consent.locations,
    model: downloadedModel
  };
}

async function markDictationPromptInitialized(context) {
  if (context && context.globalState && typeof context.globalState.update === 'function') {
    try {
      await context.globalState.update(DICTATION_INSTALL_INIT_KEY, true);
    } catch (stateErr) {
      console.warn('[DICTATION] Could not persist initialization flag:', stateErr ? stateErr.message : stateErr);
    }
  }
}

export async function initializeDictationOnStartup(context, options) {
  options = options || {};
  var vscodeApi = options.vscodeApi || vscode;
  var cfg = (vscodeApi && vscodeApi.workspace && typeof vscodeApi.workspace.getConfiguration === 'function')
    ? vscodeApi.workspace.getConfiguration('coderun')
    : null;
  var preloadEnabled = options.forcePreload === true || !cfg || typeof cfg.get !== 'function'
    ? true
    : cfg.get('preloadDictationModel', true) !== false;

  if (!preloadEnabled) {
    return { loaded: false, skipped: true, reason: 'preload_disabled' };
  }

  var rawCacheDir = options.cacheDir || (
    context && context.globalStorageUri && context.globalStorageUri.fsPath
      ? path.join(context.globalStorageUri.fsPath, 'dictation-models')
      : ''
  );
  if (!rawCacheDir) {
    return { loaded: false, skipped: true, reason: 'no_storage_uri' };
  }
  var defaultCacheDir = path.resolve(String(rawCacheDir));

  var hasInitFlag = Boolean(
    context && context.globalState && typeof context.globalState.get === 'function' &&
    context.globalState.get(DICTATION_INSTALL_INIT_KEY, false)
  );
  var isFirstInstall = !hasInitFlag;
  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : quietStatusNoop;
  var locations = resolveDictationLocations(defaultCacheDir, options.modelPath, vscodeApi);

  var availability = await checkDictationModelAvailable(locations.cacheDir, locations.modelPath, options);
  if (availability.available) {
    var cachedModel = await ensureFoundryModel(locations.cacheDir, locations.modelPath, onStatus, {
      allowDownload: false,
      sdkLoader: options.sdkLoader
    });
    if (isFirstInstall && cachedModel) {
      await markDictationPromptInitialized(context);
    }
    return {
      loaded: Boolean(cachedModel),
      skipped: !cachedModel,
      firstInstall: isFirstInstall,
      downloaded: false,
      fromPath: Boolean(locations.modelPath),
      cacheDir: locations.cacheDir
    };
  }

  if (options.allowDownload === false || (!isFirstInstall && options.promptOnSubsequentStartup !== true)) {
    return {
      loaded: false,
      skipped: true,
      firstInstall: isFirstInstall,
      reason: 'model_not_cached'
    };
  }

  var prep = await prepareDictationModelInteractive({
    cacheDir: defaultCacheDir,
    modelPath: options.modelPath,
    vscodeApi: vscodeApi,
    sdkLoader: options.sdkLoader,
    onStatus: onStatus,
    promptFn: options.promptFn,
    folderPickerFn: options.folderPickerFn,
    progressFn: options.progressFn,
    configUpdaterFn: options.configUpdaterFn
  });

  if (prep.reason === 'download_declined' && prep.choice === 'Not Now') {
    await markDictationPromptInitialized(context);
    return {
      loaded: false,
      skipped: true,
      firstInstall: isFirstInstall,
      reason: 'download_declined',
      choice: prep.choice
    };
  }

  if (!prep.loaded) {
    return {
      loaded: false,
      skipped: true,
      firstInstall: isFirstInstall,
      reason: prep.reason || 'model_not_cached',
      choice: prep.choice
    };
  }

  await markDictationPromptInitialized(context);
  return {
    loaded: true,
    skipped: false,
    firstInstall: isFirstInstall,
    downloaded: Boolean(prep.downloaded),
    fromPath: Boolean(prep.locations && prep.locations.modelPath),
    cacheDir: prep.locations ? prep.locations.cacheDir : locations.cacheDir
  };
}

export async function disposeDictationRuntime() {
  if (startingSession) {
    var pendingStart = startingSession;
    startingSession = null;
    try {
      await pendingStart;
    } catch (startErr) {
      console.debug('[DICTATION] Settled in-flight session start during dispose:', startErr ? startErr.message : startErr);
    }
  }
  await stopDictationSession();

  if (foundryModelPromise) {
    var pendingLoad = foundryModelPromise;
    foundryModelPromise = null;
    try {
      await pendingLoad;
    } catch (pendingErr) {
      console.debug('[DICTATION] Settled in-flight model load during dispose:', pendingErr ? pendingErr.message : pendingErr);
    }
  }

  var model = foundryModel;
  var manager = foundryManager;
  foundryModel = null;
  foundryModelPath = '';
  foundryManager = null;
  foundryCacheDir = '';

  var disposeError = null;
  if (model) {
    try {
      if (await model.isLoaded()) {
        await model.unload();
      }
    } catch (modelError) {
      disposeError = modelError;
    }
  }
  if (manager) {
    try {
      manager.dispose();
    } catch (managerError) {
      if (!disposeError) {
        disposeError = managerError;
      }
    }
  }
  if (disposeError) {
    throw disposeError;
  }
}
