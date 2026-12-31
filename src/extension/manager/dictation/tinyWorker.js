// Run the upstream TinyASR WASM API 10 in isolation from the extension host.
// https://github.com/dkaraush/tinyasr/blob/c2e03f2/include/tinyasr.h
import { parentPort, workerData } from 'node:worker_threads';
import { normalizeCodingWords } from './codingTerms.js';
import { createSegmenter } from './speechSegments.js';
import { gunzipSync } from 'node:zlib';
import { readVerifiedAsset, packs } from './tinyAssets.js';

var api;
var detector;
var vad;
var candidates;
var language;
var score;
var errorBuffer;
var englishCode;
var sessions = new Map();
var models = new Map();
var sampleRate = 16000;

function clockSeconds() {
  return performance.now() / 1000;
}

function allocate(size) {
  var ptr = api.tinyasr_alloc(size);
  if (!ptr) throw new Error('TinyASR allocation failed.');
  return ptr;
}

function copy(bytes) {
  var ptr = allocate(bytes.length);
  new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

function readString(ptr) {
  if (!ptr) throw new Error('TinyASR returned no result.');
  var data = Buffer.from(api.memory.buffer);
  return data.toString('utf8', ptr, data.indexOf(0, ptr));
}

function checked(ptr) {
  if (!ptr) throw new Error(readString(errorBuffer) || 'TinyASR failed to load.');
  return ptr;
}

function unpack(name) {
  return gunzipSync(readVerifiedAsset(workerData, name));
}

function initialize() {
  var module = new WebAssembly.Module(readVerifiedAsset(workerData, 'tinyasr.wasm'));
  api = new WebAssembly.Instance(module, { env: { now: clockSeconds } }).exports;
  if (api.tinyasr_version() !== 10) throw new Error('Unsupported TinyASR runtime.');
  var lid = unpack('tinylid.bin.gz');
  var ptr = copy(lid);
  detector = api.tinylid_load(ptr, lid.length);
  api.tinyasr_dealloc(ptr, lid.length);
  vad = unpack('silero_vad.onnx.gz');
  ptr = copy(vad);
  if (!detector || api.tinylid_set_vad(detector, ptr, vad.length) !== 0) {
    throw new Error('Cannot initialize TinyLID and Silero VAD.');
  }
  api.tinyasr_dealloc(ptr, vad.length);
  candidates = copy(Buffer.from('te,hi,en\0'));
  language = allocate(32);
  score = allocate(4);
  errorBuffer = allocate(512);
  englishCode = copy(Buffer.from('en\0'));
}

function loadPack(code) {
  if (models.has(code)) return models.get(code);
  if (!Object.hasOwn(packs, code)) throw new Error('Unsupported speech language.');
  var bytes = unpack(packs[code]);
  var ptr = copy(bytes);
  var activity = copy(vad);
  try {
    var handle = checked(api.tinyasr_load(ptr, bytes.length, activity, vad.length, errorBuffer, 512));
    var pack = { ptr: handle };
    models.set(code, pack);
    return pack;
  } finally {
    api.tinyasr_dealloc(ptr, bytes.length);
    api.tinyasr_dealloc(activity, vad.length);
  }
}

function identify(ptr, count) {
  var result = api.tinylid_detect(detector, ptr, count, candidates, language, 32, score);
  if (result < 0) throw new Error('Language detection failed.');
  if (!result) return null;
  var confidence = new DataView(api.memory.buffer).getFloat32(score, true);
  return { code: readString(language), confidence };
}

function openDecoder(state, prediction) {
  var pack = loadPack(prediction.code);
  state.code = prediction.code;
  // Language storage is shared by the worker. Set it for every decoder,
  // including fixed-language sessions that never call TinyLID.
  Buffer.from(api.memory.buffer, language, 32).write(state.code + '\0');
  state.ptr = checked(api.tinyasr_session_new(pack.ptr, language, api.tinyasr_clock(), 4, 0, errorBuffer, 512));
}

function selectLanguage(state, ptr, count, finish) {
  var prediction = identify(ptr, count);
  if (!prediction) return false;
  if (!finish && prediction.confidence < 0.65 && state.voiced < 2.8 * sampleRate) return false;
  openDecoder(state, prediction);
  state.firstCheck = count;
  return true;
}

function resetPhrase(state) {
  state.pending = [];
  state.count = 0;
  state.voiced = 0;
  state.nextCheck = 1.6 * sampleRate;
  state.rechecked = Boolean(state.fixedLanguage);
  state.phraseAudio = [];
  state.duration = 0;
  state.firstCheck = 0;
}

function flushAudio(state, finish, events) {
  if (!state.count) return;
  if (!state.ptr && state.fixedLanguage) openDecoder(state, { code: state.fixedLanguage });
  if (!state.ptr && !finish && state.count < 5 * sampleRate &&
      (state.count < state.nextCheck || state.voiced < sampleRate)) return;
  var size = state.count * 4;
  var ptr = allocate(size);
  try {
    var audio = new Float32Array(api.memory.buffer, ptr, state.count);
    var index = 0;
    for (var frame of state.pending) {
      for (var sample of frame) audio[index++] = sample / 32768;
    }
    if (!state.ptr && !selectLanguage(state, ptr, state.count, finish)) {
      // Retry ambiguous starts with more context. Bound retained background noise.
      if (state.count >= 5 * sampleRate) {
        var overlap = state.pending.slice(-50);
        resetPhrase(state);
        state.pending = overlap;
        state.phraseAudio = overlap.slice();
        state.duration = sampleRate;
        state.count = sampleRate;
      }
      state.nextCheck = state.count + sampleRate;
      return;
    }
    var response = api.tinyasr_session_push(state.ptr, ptr, state.count);
    appendEvents(state, events, JSON.parse(readString(response)));
    state.pending = [];
    state.count = 0;
  } finally {
    api.tinyasr_dealloc(ptr, size);
  }
}

// Recheck the opening decision after more speech. Only the current phrase
// can be revised. Earlier phrases remain committed across language changes.
function reconsider(state, events) {
  if (!state.ptr || state.rechecked || state.duration < state.firstCheck + sampleRate) return;
  var bytes = state.duration * 4;
  var ptr = allocate(bytes);
  try {
    var audio = new Float32Array(api.memory.buffer, ptr, state.duration);
    var index = 0;
    for (var frame of state.phraseAudio) {
      for (var sample of frame) audio[index++] = sample / 32768;
    }
    var prediction = identify(ptr, state.duration);
    if (!prediction || prediction.code === state.code || prediction.confidence < 0.45) return;
    api.tinyasr_session_free(state.ptr);
    state.ptr = 0;
    openDecoder(state, prediction);
    events.push({ type: 'revisePhrase' });
    var response = api.tinyasr_session_push(state.ptr, ptr, state.duration);
    appendEvents(state, events, JSON.parse(readString(response)));
    state.pending = [];
    state.count = 0;
  } finally {
    state.rechecked = true;
    api.tinyasr_dealloc(ptr, bytes);
  }
}

// Re-decode only the ambiguous span. Keep the original live partials and
// original language for the surrounding phrase.
function englishSpan(state, start, end) {
  var left = Math.max(0, Math.floor((start - 0.15) * sampleRate));
  var right = Math.min(state.duration, Math.ceil((end + 0.15) * sampleRate));
  if (!(right > left) || right - left > 4 * sampleRate) return '';
  var decoder = checked(api.tinyasr_session_new(models.get('en').ptr, englishCode, api.tinyasr_clock(), 4, 0, errorBuffer, 512));
  var padding = 2400;
  var length = right - left + 2 * padding;
  var ptr = allocate(length * 4);
  try {
    var buffer = new Float32Array(api.memory.buffer, ptr, length);
    buffer.fill(0);
    var index = 0;
    for (var frame of state.phraseAudio) {
      if (index >= right) break;
      if (index + frame.length > left) {
        for (var j = Math.max(0, left - index); j < frame.length && index + j < right; j++) {
          buffer[padding + index + j - left] = frame[j] / 32768;
        }
      }
      index += frame.length;
    }
    var decoded = JSON.parse(readString(api.tinyasr_session_push(decoder, ptr, length)));
    decoded.push(...JSON.parse(readString(api.tinyasr_session_finish(decoder))));
    var text = [];
    for (var event of decoded) {
      if (event.type === 'commit') {
        for (var word of event.words) text.push(word.text);
      }
    }
    return text.join(' ');
  } finally {
    api.tinyasr_session_free(decoder);
    api.tinyasr_dealloc(ptr, length * 4);
  }
}

function appendEvents(state, events, decoded) {
  function recognizeEnglish(start, end) {
    return englishSpan(state, start, end);
  }
  for (var event of decoded) {
    if (state.code !== 'en' && event.type === 'commit') {
      event.words = normalizeCodingWords(event.words, recognizeEnglish);
    }
    events.push(event);
  }
}

function finishPhrase(state, events) {
  flushAudio(state, true, events);
  reconsider(state, events);
  if (state.ptr) {
    appendEvents(state, events, JSON.parse(readString(api.tinyasr_session_finish(state.ptr))));
    api.tinyasr_session_free(state.ptr);
    state.ptr = 0;
    events.push({ type: 'phraseEnd' });
  }
  resetPhrase(state);
}

function pushAudio(state, chunk, finish) {
  var events = [];
  function onFrame(frame, voiced, boundary) {
    if (state.duration < 12 * sampleRate) {
      state.phraseAudio.push(frame);
      state.duration += frame.length;
    }
    state.pending.push(frame);
    state.count += frame.length;
    if (voiced) state.voiced += frame.length;
    if (boundary) finishPhrase(state, events);
    else if (state.count >= 1600) {
      flushAudio(state, false, events);
      if (!state.rechecked && state.duration >= 4 * sampleRate) reconsider(state, events);
    }
  }
  var samples = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2);
  state.segmenter.feed(samples, finish, onFrame);
  if (finish) finishPhrase(state, events);
  return events;
}

function processRequest(request) {
  var id = request.session;
  if (request.op === 'start') {
    var fixedLanguage = Object.hasOwn(packs, request.language) ? request.language : null;
    var initial = { segmenter: createSegmenter(), ptr: 0, fixedLanguage };
    resetPhrase(initial);
    sessions.set(id, initial);
    return [];
  }
  var state = sessions.get(id);
  if (request.op === 'dispose') {
    if (state?.ptr) {
      api.tinyasr_session_free(state.ptr);
    }
    sessions.delete(id);
    return [];
  }
  var finish = request.op === 'finish';
  return pushAudio(state, request.chunk || new Uint8Array(), finish);
}

function handleRequest(request) {
  try {
    parentPort.postMessage({ id: request.id, events: processRequest(request) });
  } catch (error) {
    parentPort.postMessage({ id: request.id, error: error.message });
  }
}

initialize();
for (var code of Object.keys(packs)) loadPack(code);
parentPort.on('message', handleRequest);
parentPort.postMessage({ id: 0, languages: Array.from(models.keys()), memoryBytes: api.memory.buffer.byteLength });
