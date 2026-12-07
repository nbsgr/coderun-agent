// foundryModelManager.js
// Resolves dictation model locations and manages Foundry Local SDK runtime, registration, and caching.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ==========================================
// FOUNDRY MODEL RESOLUTION & RUNTIME LIFECYCLE
// ==========================================

export var MODEL_ALIAS = 'nemotron-3.5-asr-streaming-0.6b';
export var MODEL_VARIANT = MODEL_ALIAS + '-generic-cpu';
export var MODEL_TASK = 'automatic-speech-recognition';
export var MODEL_APP_NAME = 'CodeRunAgent';
export var DICTATION_INSTALL_INIT_KEY = 'coderun.dictationModelInitialized';

var foundryManager = null;
var foundryModel = null;
var foundryModelPath = '';
var foundryCacheDir = '';
var foundryModelPromise = null;

function resolveConfiguredModelDir(vscodeApi) {
  var api = vscodeApi || vscode;
  var configuration = api && api.workspace && typeof api.workspace.getConfiguration === 'function'
    ? api.workspace.getConfiguration('coderun')
    : null;
  if (!configuration || typeof configuration.get !== 'function') return '';
  return String(configuration.get('dictationModelPath', '') || '').trim();
}

function getCopilotDefaultModelDir() {
  var appData = process.env.APPDATA || '';
  if (!appData) return '';
  var defaultPath = path.join(appData, 'Code', 'chatDictationModels', 'Microsoft', MODEL_VARIANT + '-3', 'v3');
  if (fs.existsSync(path.join(defaultPath, 'inference_model.json'))) return defaultPath;
  return '';
}

export function resolveDictationLocations(defaultCacheDir, configuredPathOverride, vscodeApi) {
  var fallbackCache = defaultCacheDir ? path.resolve(String(defaultCacheDir)) : '';
  if (configuredPathOverride === '') {
    return { cacheDir: fallbackCache, modelPath: '', customCachePath: '' };
  }
  var rawOverride = configuredPathOverride !== undefined && configuredPathOverride !== null
    ? String(configuredPathOverride).trim()
    : '';
  var configuredPath = rawOverride || resolveConfiguredModelDir(vscodeApi);

  if (configuredPath) {
    var resolvedPath = path.resolve(configuredPath);
    if (fs.existsSync(path.join(resolvedPath, 'inference_model.json'))) {
      return { cacheDir: fallbackCache, modelPath: resolvedPath, customCachePath: '' };
    }
    return { cacheDir: resolvedPath, modelPath: '', customCachePath: resolvedPath };
  }
  return { cacheDir: fallbackCache, modelPath: getCopilotDefaultModelDir(), customCachePath: '' };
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
  for (var i = 0; i < models.length; i++) {
    if (models[i].id !== modelId) continue;
    if (path.resolve(models[i].path) === path.resolve(modelPath)) return models[i];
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
  for (var i = 0; i < variants.length; i++) {
    if (variants[i].isCached && variants[i].id.indexOf('-generic-cpu:') >= 0) {
      model.selectVariant(variants[i]);
      return;
    }
  }
  for (var j = 0; j < variants.length; j++) {
    if (variants[j].isCached) {
      model.selectVariant(variants[j]);
      return;
    }
  }
}

async function resolveSdkModule(options) {
  if (options && typeof options.sdkLoader === 'function') {
    return await options.sdkLoader();
  }
  return await import('foundry-local-sdk');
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
      if (await model.isLoaded()) await model.unload();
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

export async function checkDictationModelAvailable(cacheDir, modelPath, options) {
  if (modelPath && fs.existsSync(path.join(modelPath, 'inference_model.json'))) {
    return { available: true, model: null };
  }
  var sdk = await resolveSdkModule(options);
  var manager = await getOrCreateFoundryManager(sdk, cacheDir);
  var catalogModel = await manager.catalog.getModel(MODEL_ALIAS);
  selectCachedModelVariant(catalogModel);
  return { available: Boolean(catalogModel && catalogModel.isCached), model: catalogModel };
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
    if (!model) throw new Error('Speech recognition model "' + MODEL_ALIAS + '" was not found in the Foundry catalog.');
    selectCachedModelVariant(model);
    if (!model.isCached) {
      if (!allowDownload) return null;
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

export async function ensureFoundryModel(cacheDir, modelPath, onStatus, options) {
  options = options || {};
  if (foundryModel && foundryCacheDir === cacheDir && foundryModelPath === modelPath) {
    var stillLoaded = false;
    try {
      stillLoaded = Boolean(await foundryModel.isLoaded());
    } catch (checkErr) {
      console.warn('[DICTATION] Model liveness check failed; reloading:', checkErr ? checkErr.message : checkErr);
      stillLoaded = false;
    }
    if (stillLoaded) return foundryModel;
    foundryModel = null;
    foundryModelPath = '';
  }

  if (foundryModelPromise) {
    var inFlightModel = await foundryModelPromise;
    if (inFlightModel || options.allowDownload === false) {
      if (!inFlightModel || (foundryCacheDir === cacheDir && foundryModelPath === modelPath)) return inFlightModel;
    }
  }

  if (foundryModel) {
    if (await foundryModel.isLoaded()) await foundryModel.unload();
    foundryModel = null;
    foundryModelPath = '';
  }

  foundryModelPromise = loadFoundryModel(cacheDir, modelPath, onStatus, options);
  var modelPromise = foundryModelPromise;
  try {
    return await modelPromise;
  } finally {
    if (foundryModelPromise === modelPromise) foundryModelPromise = null;
  }
}

export function isDictationModelLoaded() {
  return Boolean(foundryModel);
}

export async function disposeFoundryRuntime() {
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
      if (await model.isLoaded()) await model.unload();
    } catch (modelError) {
      disposeError = modelError;
    }
  }
  if (manager) {
    try {
      manager.dispose();
    } catch (managerError) {
      if (!disposeError) disposeError = managerError;
    }
  }
  if (disposeError) throw disposeError;
}
