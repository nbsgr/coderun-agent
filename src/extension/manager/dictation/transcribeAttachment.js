import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { selectedEngine, loadSpeechModel, checkSpeechModel } from './speechEngine.js';
import * as fm from './foundryModelManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

function ignoreStatus() {}

export async function transcribe(model, audio) {
  var prefix = 'data:audio/wav;base64,';
  if (typeof audio !== 'string' || !audio.startsWith(prefix) || audio.length > 12800200) throw new Error('Invalid audio input.');
  var bytes = Buffer.from(audio.slice(prefix.length), 'base64');
  if (bytes.length <= 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      bytes.readUInt32LE(24) !== 16000 || bytes.readUInt32LE(40) !== bytes.length - 44) throw new Error('Invalid WAV input.');
  var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'coderun-speech-'));
  var filename = path.join(directory, 'clip.wav');
  var client;
  try {
    await fs.writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
    client = model.createAudioClient();
    var result = await client.transcribe(filename);
    if (!result?.text?.trim()) throw new Error('No speech recognized.');
    return result.text.trim();
  } finally {
    try {
      await client?.dispose?.();
    } finally {
      await fs.rm(filename, { force: true });
      await fs.rmdir(directory);
    }
  }
}

export async function handleTranscription(ctx) {
  var response = { type: 'attachmentTranscript', requestId: ctx.message.requestId };
  try {
    var storage = path.join(ctx.context.globalStorageUri.fsPath, 'dictation-models');
    var locations = fm.resolveDictationLocations(storage);
    var options = { engine: selectedEngine(), allowDownload: false };
    var availability = await checkSpeechModel(locations.cacheDir, locations.modelPath, options);
    var model = availability.available && await loadSpeechModel(locations.cacheDir, locations.modelPath, ignoreStatus, options);
    if (!model) throw new Error('Install the local dictation model first.');
    response.text = await transcribe(model, ctx.message.audio);
  } catch (error) {
    response.error = error.message || 'Local transcription failed.';
  }
  wr.postWebviewMessage(ctx.webview, response, '[TRANSCRIPTION]');
}
