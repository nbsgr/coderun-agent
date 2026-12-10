// dictationPreloadService.js
// Handles interactive download prompts, custom folder selection, model preparation, and startup preloading.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as fm from './foundryModelManager.js';

// ==========================================
// INTERACTIVE DOWNLOAD & STARTUP PRELOAD
// ==========================================

function quietStatusNoop() {}

async function promptDownloadChoice(vscodeApi, options) {
  var message = 'CodeRun Voice Input (STT) uses the offline on-device Nemotron 3.5 ASR model (~600 MB disk download). Running this model locally uses RAM and CPU/GPU resources while active. Download now?';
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
      locations: fm.resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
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
        locations: fm.resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
      };
    }
    var chosenFolder = path.resolve(String(rawFolder));
    await persistConfiguredModelPath(chosenFolder, vscodeApi, options);
    return {
      approved: true,
      choice: choice,
      locations: fm.resolveDictationLocations(defaultCacheDir, chosenFolder, vscodeApi)
    };
  }

  return {
    approved: true,
    choice: choice,
    locations: fm.resolveDictationLocations(defaultCacheDir, currentCustomPath || '', vscodeApi)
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
  if (!defaultCacheDir) throw new Error('Dictation requires the extension global storage directory.');

  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : quietStatusNoop;
  var locations = fm.resolveDictationLocations(defaultCacheDir, options.modelPath, vscodeApi);
  var availability = await fm.checkDictationModelAvailable(locations.cacheDir, locations.modelPath, options);

  if (availability.available) {
    if (options.loadIfReady === false) {
      return {
        ready: true,
        loaded: fm.isDictationModelLoaded(),
        downloaded: false,
        reason: 'cached_ready',
        locations: locations,
        model: availability.model
      };
    }
    var existingModel = await fm.ensureFoundryModel(locations.cacheDir, locations.modelPath, onStatus, {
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
    return await fm.ensureFoundryModel(consent.locations.cacheDir, consent.locations.modelPath, onStatus, {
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
      await context.globalState.update(fm.DICTATION_INSTALL_INIT_KEY, true);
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
  var sttEnabled = options.forceEnableStt === true
    ? true
    : (cfg && typeof cfg.get === 'function' ? cfg.get('enableStt', false) === true : false);

  if (!sttEnabled) {
    return { loaded: false, skipped: true, reason: 'stt_disabled' };
  }

  var preloadEnabled = options.forcePreload === true
    ? true
    : (cfg && typeof cfg.get === 'function' ? cfg.get('preloadDictationModel', false) === true : false);

  if (!preloadEnabled) {
    return { loaded: false, skipped: true, reason: 'preload_disabled' };
  }

  var rawCacheDir = options.cacheDir || (
    context && context.globalStorageUri && context.globalStorageUri.fsPath
      ? path.join(context.globalStorageUri.fsPath, 'dictation-models')
      : ''
  );
  if (!rawCacheDir) return { loaded: false, skipped: true, reason: 'no_storage_uri' };
  var defaultCacheDir = path.resolve(String(rawCacheDir));

  var hasInitFlag = Boolean(
    context && context.globalState && typeof context.globalState.get === 'function' &&
    context.globalState.get(fm.DICTATION_INSTALL_INIT_KEY, false)
  );
  var isFirstInstall = !hasInitFlag;
  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : quietStatusNoop;
  var locations = fm.resolveDictationLocations(defaultCacheDir, options.modelPath, vscodeApi);

  var availability = await fm.checkDictationModelAvailable(locations.cacheDir, locations.modelPath, options);
  if (availability.available) {
    var cachedModel = await fm.ensureFoundryModel(locations.cacheDir, locations.modelPath, onStatus, {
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

  // Never download or prompt automatically on VS Code startup unless explicitly approved
  if (options.allowDownload !== true) {
    return {
      loaded: false,
      skipped: true,
      firstInstall: isFirstInstall,
      reason: 'model_not_cached'
    };
  }
  if (!isFirstInstall && options.promptOnSubsequentStartup !== true) {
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
