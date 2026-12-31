// asrStreamSession.js
// Manages live microphone audio capture, PCM buffering, Foundry ASR streaming session, and cleanup.
// Pure functions, traditional function declarations only.

import * as path from 'node:path';
import { createRequire } from 'node:module';
import { selectedEngine, loadSpeechModel } from './speechEngine.js';
import { disposeTinyRuntime } from './tinyRuntime.js';
import * as ts from './transcriptState.js';
import * as fm from './foundryModelManager.js';

// ==========================================
// LIVE ASR AUDIO STREAMING SESSION
// ==========================================

var require = createRequire(import.meta.url);
var DEFAULT_SAMPLE_RATE = 16000;
var MAX_PENDING_AUDIO_BYTES = 64 * 1024 * 1024;

var activeSession = null;
var startingSession = null;

function normalizeError(error) {
  return error instanceof Error ? error : new Error(String(error));
}

function reportSessionError(state, error) {
  if (!state.failure) state.failure = normalizeError(error);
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
    if (session) await session.dispose();
  } finally {
    if (audioClient) audioClient.dispose();
  }
}

async function cleanupFailedSession(state) {
  if (state.openPromise) {
    try {
      await state.openPromise;
    } catch (openError) {
      console.debug('[DICTATION] Cleanup after failed open:', openError ? openError.message : openError);
    }
  }
  await releaseSessionResources(state);
}

async function failSession(state, error) {
  reportSessionError(state, error);
  if (state.stopPromise || state.cleanupPromise) return state.cleanupPromise;
  try {
    stopRecorder(state);
  } catch (stopError) {
    console.warn('[CODERUN ASR] Failed to stop microphone after dictation error:', stopError.message);
  }
  state.cleanupPromise = cleanupFailedSession(state);
  try {
    await state.cleanupPromise;
  } finally {
    if (activeSession === state) activeSession = null;
  }
}

function handleSessionFailure(state, error) {
  failSession(state, error).catch(function onDictationCleanupError(cleanupError) {
    console.error('[CODERUN ASR] Failed to release dictation session:', cleanupError.message);
  });
}

function enqueueAudioChunk(state, session, chunk) {
  state.queuedBytes += chunk.byteLength;
  if (state.queuedBytes > MAX_PENDING_AUDIO_BYTES) {
    handleSessionFailure(state, new Error('Speech recognition cannot keep up with microphone input.'));
    return;
  }
  var appendPromise = state.appendChain.then(function appendAudioChunk() {
    state.queuedBytes -= chunk.byteLength;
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
    if (state.consumePromise) {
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
  var update = ts.applyTranscriptionResult(state.transcript, result);
  if (update.text || result?.snapshot === '') {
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
  for (var i = 0; i < pendingChunks.length; i++) {
    enqueueAudioChunk(state, session, pendingChunks[i]);
  }
}

async function openTranscriptionSession(state) {
  var model = await loadSpeechModel(state.cacheDir, state.modelPath, state.onStatus, {
    allowDownload: false,
    engine: state.engine,
    sdkLoader: state.sdkLoader
  });
  if (state.failure || (state.captureStopped && state.pendingChunks.length === 0)) return;
  if (!model) throw new Error('Local speech recognition model could not be loaded.');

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
  if (!state.captureStopped) state.onStatus('listening');
}

async function finishSession(state) {
  try {
    if (state.openPromise) await state.openPromise;
    if (state.failure) throw state.failure;

    if (state.session) {
      await state.appendChain;
      if (state.failure) throw state.failure;
      await state.session.stop();
      if (state.consumePromise) await state.consumePromise;
      if (state.failure) throw state.failure;
    }

    await releaseSessionResources(state);
    state.onFinal(ts.getCumulativeTranscript(state.transcript).trim());
    state.onStatus('stopped');
  } catch (finishError) {
    reportSessionError(state, finishError);
    try {
      await releaseSessionResources(state);
    } catch (cleanupError) {
      console.error('[CODERUN ASR] Failed to release dictation session:', cleanupError.message);
    }
  } finally {
    if (activeSession === state) activeSession = null;
  }
}

function sessionLanguage(options) {
  if (options.engine === 'nemotron') return 'en-US';
  return ['te', 'hi', 'en'].includes(options.langTag) ? options.langTag : 'auto';
}

async function beginDictationSession(options) {
  var recorder = options.recorderFactory
    ? options.recorderFactory()
    : new (require('@kstonekuan/audio-capture')).Recorder();
  var resolvedLocations = fm.resolveDictationLocations(options.cacheDir, options.modelPath, options.vscodeApi);
  var effectiveCacheDir = options.cacheDir ? path.resolve(String(options.cacheDir)) : resolvedLocations.cacheDir;
  var effectiveModelPath = options.modelPath !== undefined ? String(options.modelPath || '') : resolvedLocations.modelPath;
  if (!options.modelPath && resolvedLocations.customCachePath) {
    effectiveCacheDir = resolvedLocations.customCachePath;
  }
  var state = {
    recorder: recorder,
    engine: options.engine,
    cacheDir: effectiveCacheDir,
    modelPath: effectiveModelPath,
    sdkLoader: options.sdkLoader || null,
    language: sessionLanguage(options),
    onStatus: options.onStatus,
    onPartial: options.onPartial,
    onFinal: options.onFinal,
    onError: options.onError,
    transcript: ts.createTranscriptState(),
    pendingChunks: [],
    pendingAudioBytes: 0,
    queuedBytes: 0,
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
  function noopCb() {}
  var onStatus = typeof options.onStatus === 'function' ? options.onStatus : noopCb;
  var onPartial = typeof options.onPartial === 'function' ? options.onPartial : noopCb;
  var onFinal = typeof options.onFinal === 'function' ? options.onFinal : noopCb;
  var onError = typeof options.onError === 'function' ? options.onError : noopCb;
  var cacheDir = String(options.cacheDir || '').trim();
  if (!cacheDir) throw new Error('Dictation requires the extension global storage directory.');
  cacheDir = path.resolve(cacheDir);

  if (startingSession) return startingSession;
  async function runSerializedStart() {
    if (activeSession) await stopDictationSession();
    return await beginDictationSession({
      cacheDir: cacheDir,
      engine: selectedEngine(options),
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
    if (startingSession === startPromise) startingSession = null;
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
  if (!state.stopPromise) state.stopPromise = finishSession(state);
  await state.stopPromise;
}

export function isDictationActive() {
  return Boolean(activeSession || startingSession);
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
  await disposeTinyRuntime();
  await fm.disposeFoundryRuntime();
}
