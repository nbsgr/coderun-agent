import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fm from './foundryModelManager.js';
import { missingAssets, downloadTinyAssets } from './tinyAssets.js';
import { ensureTinyRuntime, tinyLoaded, runtimeVersion } from './tinyRuntime.js';

export function selectedEngine(options = {}) {
  var api = options.vscodeApi || vscode;
  var value = options.engine || api.workspace?.getConfiguration?.('coderun')?.get?.('dictationEngine', 'tinyasr');
  return value === 'nemotron' ? 'nemotron' : 'tinyasr';
}

export function modelDescription(options) {
  return selectedEngine(options) === 'nemotron'
    ? 'Nemotron 3.5 ASR (~600 MB)'
    : 'TinyASR (Telugu, Hindi and English, Silero VAD, ~106 MiB from GitHub)';
}

export function isDictationModelLoaded(engine) {
  if (engine === 'tinyasr') return tinyLoaded();
  if (engine === 'nemotron') return fm.isDictationModelLoaded();
  return tinyLoaded() || fm.isDictationModelLoaded();
}

export async function checkSpeechModel(cacheDir, modelPath, options) {
  if (selectedEngine(options) === 'nemotron') return fm.checkDictationModelAvailable(cacheDir, modelPath, options);
  var directory = path.join(cacheDir, 'tinyasr');
  if (tinyLoaded(directory)) return { available: true, model: null };
  var missing = await missingAssets(directory);
  return { available: !missing.length, model: null };
}

export async function loadSpeechModel(cacheDir, modelPath, onStatus, options) {
  if (selectedEngine(options) === 'nemotron') return fm.ensureFoundryModel(cacheDir, modelPath, onStatus, options);
  var directory = path.join(cacheDir, 'tinyasr');
  var version = runtimeVersion();
  if (options.allowDownload) await downloadTinyAssets(directory, options.progress, options.fetchAssetUrl);
  if (version !== runtimeVersion()) throw new Error('Voice input settings changed during download.');
  onStatus('loading');
  return ensureTinyRuntime(directory);
}
