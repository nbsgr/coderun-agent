import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as dm from '../../src/extension/manager/dictationManager.js';
import * as dc from '../../src/extension/controller/dictation/dictationController.js';
import { offerVoiceSetup } from '../../src/extension/manager/dictation/sttControlService.js';
import { createSegmenter } from '../../src/extension/manager/dictation/speechSegments.js';
import { normalizeCodingWords } from '../../src/extension/manager/dictation/codingTerms.js';
import { selectedEngine } from '../../src/extension/manager/dictation/speechEngine.js';
import * as ui from '../../src/UI/manager/voiceMedia/chatDictationManager.js';

async function temporaryProfile(t) {
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'coderun-asr-'));
  async function cleanup() {
    await dm.disposeDictationRuntime();
    await fs.rm(directory, { recursive: true, force: true });
  }
  t.after(cleanup);
  var state = new Map();
  function get(key) {
    return state.get(key);
  }
  function update(key, value) {
    state.set(key, value);
  }
  return { globalState: { get, update }, globalStorageUri: { fsPath: directory } };
}

async function verifyConsent(t) {
  var context = await temporaryProfile(t);
  var calls = 0;
  function decline(message) {
    calls++;
    assert.match(message, /TinyASR/);
    assert.match(message, /Telugu, Hindi and English/);
    return 'Not Now';
  }
  function unexpected() {
    assert.fail('Unexpected download, SDK load or prompt');
  }
  assert.equal(selectedEngine(), 'tinyasr');
  var options = { promptFn: decline, fetchAssetUrl: unexpected, sdkLoader: unexpected };
  var result = await offerVoiceSetup(context, options);
  assert.equal(result.reason, 'download_declined');
  await offerVoiceSetup(context, options);
  assert.equal(calls, 1);
  assert.deepEqual(await fs.readdir(context.globalStorageUri.fsPath), []);
  var startup = { forceEnableStt: true, forcePreload: true, sdkLoader: unexpected, promptFn: unexpected };
  assert.equal((await dm.initializeDictationOnStartup(context, startup)).reason, 'model_not_cached');
  startup.engine = 'nemotron';
  assert.equal((await dm.initializeDictationOnStartup(context, startup)).reason, 'on_demand_only');
  assert.equal(dm.isDictationModelLoaded(), false);
}

async function rejectDamagedAsset(t) {
  var context = await temporaryProfile(t);
  var cacheDir = context.globalStorageUri.fsPath;
  var progress = 0;
  var approved = false;
  function approve() {
    approved = true;
    return 'Download (Default)';
  }
  function report(update) {
    progress += update.increment;
  }
  function showProgress(settings, run) {
    assert.match(settings.title, /TinyASR/);
    return run({ report });
  }
  function download(url) {
    assert.ok(approved);
    assert.ok(url.endsWith('/web/tinyasr.wasm'));
    return new Response(new Uint8Array(885977));
  }
  var options = { cacheDir, promptFn: approve, progressFn: showProgress, fetchAssetUrl: download };
  await assert.rejects(dm.prepareDictationModelInteractive(options), /integrity check/);
  assert.deepEqual(await fs.readdir(path.join(cacheDir, 'tinyasr')), []);
  assert.equal(progress, 0);
  assert.equal(dm.isDictationModelLoaded(), false);
}

function verifyTranscript() {
  var state = dm.createTranscriptState();
  dm.applyTranscriptionResult(state, { snapshot: 'The weather is fine' });
  var corrected = dm.applyTranscriptionResult(state, { snapshot: 'The weather is nice' });
  assert.equal(corrected.text, 'The weather is nice');
  var result = dm.applyTranscriptionResult(state, { content: [{ text: '<en-US> Speech' }], is_final: true });
  assert.equal(result.text, 'Speech');
  var original = globalThis.window;
  function noop() {}
  var input = { value: 'Draft', focus: noop };
  try {
    globalThis.window = { VSCODE_API: { postMessage: noop } };
    ui.registerDictationUI(null, input);
    ui.setDictationEnabled(true);
    ui.toggleDictation();
    ui.handleDictationMessage({ type: 'dictationPartial', text: 'first' });
    ui.toggleDictation();
    ui.handleDictationMessage({ type: 'dictationFinal', text: 'final words' });
    assert.equal(input.value, 'Draft final words');
  } finally {
    globalThis.window = original;
    ui.setDictationEnabled(false);
  }
}

async function verifyStoppedSetup(t) {
  var context = await temporaryProfile(t);
  var recorded = false;
  function recorderFactory() {
    recorded = true;
    throw new Error('Unexpected capture');
  }
  function postMessage() {}
  var view = { postMessage };
  async function cancelSetup() {
    await dc.handleStopDictation(view);
    return 'Not Now';
  }
  await dc.handleStartDictation({}, view, context, { promptFn: cancelSetup, recorderFactory, forceEnableStt: true });
  assert.equal(recorded, false);
  assert.equal(dm.isDictationActive(), false);
}

function verifyLanguagePicker() {
  var original = globalThis.window;
  var originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  var stored = new Map();
  var request;
  function getItem(key) {
    return stored.get(key);
  }
  function setItem(key, value) {
    stored.set(key, value);
  }
  function postMessage(message) {
    request = message;
  }
  function focus() {}
  try {
    globalThis.window = { VSCODE_API: { postMessage } };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem, setItem } });
    var picker = {};
    var input = { value: '', focus };
    ui.registerDictationUI(null, input, null, null, picker);
    ui.setDictationEnabled(false, 'tinyasr');
    assert.equal(picker.hidden, true);
    ui.setDictationEnabled(true, 'tinyasr');
    assert.equal(picker.hidden, false);
    assert.equal(picker.value, 'en');
    for (var code of ['en', 'te', 'hi', 'te']) {
      picker.value = code;
      picker.onchange();
      ui.toggleDictation();
      assert.equal(request.langTag, code);
      assert.equal(picker.disabled, true);
      ui.handleDictationMessage({ type: 'dictationStatus', status: 'listening' });
      assert.equal(picker.disabled, true);
      ui.toggleDictation();
      ui.handleDictationMessage({ type: 'dictationStatus', status: 'stopped' });
      assert.equal(picker.disabled, false);
    }
    assert.equal(stored.get('coderun.dictationLanguage'), 'te');
    var nextPicker = {};
    ui.registerDictationUI(null, input, null, null, nextPicker);
    assert.equal(nextPicker.value, 'te');
    ui.handleDictationMessage({ type: 'sttState', enabled: true, engine: 'nemotron' });
    assert.equal(nextPicker.hidden, true);
    ui.toggleDictation();
    assert.equal(request.langTag, 'en-US');
    ui.handleDictationMessage({ type: 'dictationStatus', status: 'stopped' });
    ui.setDictationEnabled(true, 'tinyasr');
    assert.equal(nextPicker.value, 'te');
    for (var legacy of ['auto', 'unknown']) {
      stored.set('coderun.dictationLanguage', legacy);
      ui.registerDictationUI(null, input, null, null, nextPicker);
      assert.equal(nextPicker.value, 'en');
      ui.toggleDictation();
      assert.equal(request.langTag, 'en');
      ui.handleDictationMessage({ type: 'dictationStatus', status: 'stopped' });
    }
  } finally {
    ui.registerDictationUI(null, null);
    ui.setDictationEnabled(false, 'tinyasr');
    globalThis.window = original;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
}

function verifySegmentation() {
  var pcm = new Int16Array(68003);
  pcm.fill(1200, 24000, 36000);
  pcm.fill(-1500, 49000);
  function split(chunkSize) {
    var segmenter = createSegmenter();
    var counts = [0];
    function capture(frame, voiced, boundary) {
      for (var value of frame) {
        if (value !== 0) counts[counts.length - 1]++;
      }
      if (boundary) counts.push(0);
    }
    for (var offset = 0; offset < pcm.length; offset += chunkSize) {
      segmenter.feed(pcm.subarray(offset, offset + chunkSize), false, capture);
    }
    segmenter.feed(new Int16Array(), true, capture);
    return counts;
  }
  assert.deepEqual(split(161), [12000, 19003]);
  assert.deepEqual(split(32000), [12000, 19003]);
}

function verifyMixedSpelling() {
  function confirm() {
    return 'JavaScript file';
  }
  function uncertain() {
    return '';
  }
  function text(word) {
    return word.text;
  }
  var words = [{ text: 'కొత్త' }, { text: 'జావా' }, { text: 'స్క్రిప్ట్' }, { text: 'ఫైల్,' }, { text: 'చేయండి' }];
  assert.deepEqual(normalizeCodingWords(words, confirm).map(text), ['కొత్త', 'JavaScript', 'file,', 'చేయండి']);
  var ambiguous = [{ text: 'జాబ్' }, { text: 'స్క్రిప్ట్' }, { text: '5' }];
  assert.deepEqual(normalizeCodingWords(ambiguous, uncertain).map(text), ['జాబ్', 'script', '5']);
  var hindi = [{ text: 'इस' }, { text: 'फाइल' }, { text: 'में' }, { text: 'arrow' }, { text: 'fix' }];
  assert.deepEqual(normalizeCodingWords(hindi, uncertain).map(text), ['इस', 'file', 'में', 'arrow', 'fix']);
}

test('chat language selection is remembered, locked during recording and limited to TinyASR', verifyLanguagePicker);
test('language boundaries preserve audio across microphone and attachment chunk sizes', verifySegmentation);
test('mixed coding terms keep native grammar and require evidence for ambiguous words', verifyMixedSpelling);
test('first use asks once and startup never loads Nemotron', verifyConsent);
test('a damaged runtime cannot enter the speech cache', rejectDamagedAsset);
test('live revisions and manual stop preserve the draft and final words', verifyTranscript);
test('stop during setup never starts the microphone', verifyStoppedSetup);
