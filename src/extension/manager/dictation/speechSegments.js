// 16 kHz mono PCM. A short quiet gap is a chance to re-detect the
// language. Silero still decides whether a phrase contains any speech.
var frameSize = 320;
var pauseFrames = 23;
var preRollFrames = 8;

export function createSegmenter() {
  var frame = new Int16Array(frameSize);
  var used = 0;
  var quiet = 0;
  var active = false;
  var preRoll = [];
  var noise = 24;

  function processFrame(samples, emit) {
    var power = 0;
    for (var sample of samples) power += sample * sample;
    var rms = Math.sqrt(power / samples.length);
    var voiced = rms > Math.max(12, noise * 2.5);
    if (!voiced) noise += (rms - noise) * 0.12;
    else noise = Math.min(180, noise + 0.3);
    noise = Math.min(noise, 180);

    if (!active && !voiced) {
      preRoll.push(samples);
      if (preRoll.length > preRollFrames) preRoll.shift();
      return;
    }
    if (!active) {
      for (var part of preRoll) emit(part, false, false);
      preRoll = [];
      active = true;
    }
    quiet = voiced ? 0 : quiet + 1;
    var boundary = quiet >= pauseFrames;
    emit(samples, voiced, boundary);
    if (boundary) {
      active = false;
      quiet = 0;
    }
  }

  function feed(samples, finish, emit) {
    var offset = 0;
    while (offset < samples.length) {
      var length = Math.min(frameSize - used, samples.length - offset);
      frame.set(samples.subarray(offset, offset + length), used);
      used += length;
      offset += length;
      if (used === frameSize) {
        processFrame(frame, emit);
        frame = new Int16Array(frameSize);
        used = 0;
      }
    }
    if (finish && used) processFrame(frame.subarray(0, used), emit);
  }
  return { feed };
}
