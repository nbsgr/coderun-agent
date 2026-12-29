// User-triggered local conversion. No network requests or hidden provider changes.
function waitFor(video, eventName) {
  function register(resolve, reject) {
    function finish() {
      clearTimeout(timer);
      video.removeEventListener(eventName, ready);
      video.removeEventListener('error', failed);
    }
    function ready() {
      finish();
      resolve();
    }
    function failed() {
      finish();
      reject(new Error('Unable to decode video. Try a browser-supported codec.'));
    }
    var timer = setTimeout(failed, 15000);
    video.addEventListener(eventName, ready);
    video.addEventListener('error', failed);
  }
  return new Promise(register);
}

export async function videoFrames(file) {
  var video = document.createElement('video');
  var url = URL.createObjectURL(file);
  video.muted = true;
  try {
    var loaded = waitFor(video, 'loadeddata');
    video.src = url;
    await loaded;
    if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error('Video duration unavailable.');
    var canvas = document.createElement('canvas');
    var scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    var frames = [];
    for (var i = 0; i < 4; i++) {
      var seek = waitFor(video, 'seeked');
      video.currentTime = video.duration * (i + 0.5) / 4;
      await seek;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(canvas.toDataURL('image/jpeg', 0.82));
    }
    return frames;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

// Mono PCM WAV for the installed CodeRun speech recognizer.
export async function audioWave(file) {
  var context = new OfflineAudioContext(1, 1, 16000);
  var decoded = await context.decodeAudioData(await file.arrayBuffer());
  if (decoded.duration > 300) throw new Error('Local transcription accepts clips up to five minutes.');
  var samples = decoded.getChannelData(0);
  var bytes = new Uint8Array(44 + samples.length * 2);
  var view = new DataView(bytes.buffer);
  var encoder = new TextEncoder();
  bytes.set(encoder.encode('RIFF'));
  view.setUint32(4, bytes.length - 8, true);
  bytes.set(encoder.encode('WAVEfmt '), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(encoder.encode('data'), 36);
  view.setUint32(40, bytes.length - 44, true);
  for (var i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, Math.round(32767 * Math.max(-1, Math.min(1, samples[i]))), true);
  }
  return bytes;
}
