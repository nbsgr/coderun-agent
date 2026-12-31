import { Worker } from 'node:worker_threads';
import { PassThrough } from 'node:stream';
import { readFile } from 'node:fs/promises';

var runtime;
var nextId = 0;
var version = 0;

export function runtimeVersion() {
  return version;
}

function createRuntime(directory) {
  var worker = new Worker(new URL('./tinyWorker.js', import.meta.url), {
    workerData: directory,
    execArgv: []
  });
  var pending = new Map();
  var failure;
  var model = { createAudioClient: createClient };
  var instance = { directory, ready: waitForReply(0), terminate, loaded: false };

  function waitForReply(id) {
    function register(resolve, reject) {
      pending.set(id, { resolve, reject });
    }
    return new Promise(register);
  }

  function onReply(message) {
    var request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else if (!message.id) {
      instance.languages = message.languages;
      instance.memoryBytes = message.memoryBytes;
      instance.loaded = true;
      request.resolve(model);
    } else request.resolve(message.events);
  }

  function onFailure(error) {
    failure = error;
    if (runtime === instance) runtime = null;
    for (var request of pending.values()) request.reject(error);
    pending.clear();
  }

  function onExit(code) {
    onFailure(new Error('TinyASR worker exited (' + code + ').'));
  }

  function terminate() {
    onFailure(new Error('TinyASR was unloaded.'));
    return worker.terminate();
  }

  function send(session, op, chunk, language) {
    if (failure) throw failure;
    var id = ++nextId;
    worker.postMessage({ id, session, op, chunk, language });
    return waitForReply(id);
  }

  function createSession() {
    var session = ++nextId;
    var settings = { language: 'auto' };
    var output = new PassThrough({ objectMode: true });
    var words = [];
    var phraseStart = 0;
    var current = '';

    function publish(events) {
      for (var event of events) {
        var displayed;
        if (event.type === 'phraseEnd') {
          phraseStart = words.length;
          displayed = words;
        } else if (event.type === 'revisePhrase') {
          words.length = phraseStart;
          continue;
        } else if (event.type === 'commit' || event.type === 'replace') {
          if (event.type === 'replace') words.length = phraseStart;
          words.push(...event.words);
          displayed = words;
        } else if (event.type === 'partial') {
          displayed = words.concat(event.open, event.tail);
        } else continue;
        var text = '';
        for (var word of displayed) {
          if (text && !word.join) text += ' ';
          text += word.text;
        }
        if (current === text) continue;
        current = text;
        if (!output.destroyed) output.write({ snapshot: text, is_final: event.type !== 'partial' });
      }
    }

    async function start() {
      await send(session, 'start', undefined, settings.language);
    }
    async function append(chunk) {
      publish(await send(session, 'push', chunk));
    }
    async function stop() {
      publish(await send(session, 'finish'));
      output.end();
      return current;
    }
    async function dispose() {
      output.destroy();
      if (!failure) await send(session, 'dispose');
    }
    function getStream() {
      return output;
    }
    return { settings, start, append, stop, dispose, getStream };
  }

  async function transcribe(filename) {
    var wav = await readFile(filename);
    if (wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 ||
        wav.toString('ascii', 36, 40) !== 'data' || wav.length % 2) throw new Error('Expected mono PCM16 WAV.');
    var session = createSession();
    session.getStream().resume();
    try {
      await session.start();
      for (var i = 44; i < wav.length; i += 64000) {
        await session.append(wav.subarray(i, i + 64000));
      }
      return { text: await session.stop() };
    } finally {
      await session.dispose();
    }
  }

  function disposeClient() {
    // Sessions own their streams. The shared worker stays warm until runtime disposal.
  }
  function createClient() {
    return { settings: {}, createLiveTranscriptionSession: createSession, transcribe, dispose: disposeClient };
  }

  worker.on('message', onReply);
  worker.on('error', onFailure);
  worker.on('exit', onExit);
  return instance;
}

export function ensureTinyRuntime(directory) {
  if (runtime && runtime.directory !== directory) runtime.terminate();
  if (!runtime) runtime = createRuntime(directory);
  return runtime.ready;
}

export function tinyStartupInfo() {
  if (!runtime?.loaded) return null;
  return { languages: runtime.languages.slice(), memoryBytes: runtime.memoryBytes };
}

export function tinyLoaded(directory) {
  return Boolean(runtime?.loaded && (!directory || directory === runtime.directory));
}

export async function disposeTinyRuntime() {
  version++;
  if (runtime) await runtime.terminate();
}
