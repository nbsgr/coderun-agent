// ttsManager.js (extension side)
// Sequential OS built-in Text-to-Speech queue and runtime lifecycle manager.
// Strict traditional function declarations only.

import { spawn } from 'child_process';

var MAX_SPOKEN_CHARS = 1500;

var speechQueue = [];
var activeChild = null;
var activeUtterance = null;
var activeSessionId = '';
var isPumping = false;
var utteranceSeq = 0;
var statusListener = null;

export function setTtsStatusListener(listenerFn) {
  statusListener = typeof listenerFn === 'function' ? listenerFn : null;
}

function emitTtsStatus(payload, itemListener) {
  if (typeof itemListener === 'function') {
    try {
      itemListener(payload);
    } catch (itemErr) {
      console.debug('[TTS] Item status listener error:', itemErr ? itemErr.message : itemErr);
    }
  }
  if (typeof statusListener === 'function') {
    try {
      statusListener(payload);
    } catch (globalErr) {
      console.debug('[TTS] Global status listener error:', globalErr ? globalErr.message : globalErr);
    }
  }
}

export function normalizeSpokenText(rawText) {
  var text = String(rawText === undefined || rawText === null ? '' : rawText);
  text = text.replace(/```[\s\S]*?```/g, ' code snippet ');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  text = text.replace(/[*_~#>|]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_SPOKEN_CHARS) {
    text = text.substring(0, MAX_SPOKEN_CHARS).trim();
  }
  return text;
}

export function clampTtsRate(rateValue) {
  var num = Number(rateValue);
  if (!Number.isFinite(num) || num <= 0) {
    return 1.0;
  }
  if (num < 0.5) return 0.5;
  if (num > 2.0) return 2.0;
  return num;
}

export function rateMultiplierToSapi(rateValue) {
  var clamped = clampTtsRate(rateValue);
  var sapi = Math.round((clamped - 1.0) * 6);
  if (sapi < -10) return -10;
  if (sapi > 10) return 10;
  return sapi;
}

export function rateMultiplierToMacWpm(rateValue) {
  var clamped = clampTtsRate(rateValue);
  return Math.round(180 * clamped);
}

export function rateMultiplierToEspeakWpm(rateValue) {
  var clamped = clampTtsRate(rateValue);
  return Math.round(170 * clamped);
}

function sanitizeVoiceOption(rawVoice) {
  var v = rawVoice ? String(rawVoice).trim() : '';
  if (!v || v.charAt(0) === '-') {
    return '';
  }
  for (var i = 0; i < v.length; i++) {
    var code = v.charCodeAt(i);
    if (code < 32 || code === 127) {
      return '';
    }
  }
  return v;
}

export function buildTtsCommandSpec(utterance, platformOverride) {
  var platform = platformOverride || process.platform;
  var cleanText = normalizeSpokenText(utterance && utterance.text);
  var voice = sanitizeVoiceOption(utterance && utterance.voice);
  var rate = clampTtsRate(utterance && utterance.rate);

  if (platform === 'win32') {
    var psScript = [
      'Add-Type -AssemblyName System.Speech;',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      'if ($env:CODERUN_TTS_VOICE) { try { $synth.SelectVoice($env:CODERUN_TTS_VOICE) } catch {} };',
      '$rateVal = 0;',
      '[void][int]::TryParse($env:CODERUN_TTS_RATE, [ref]$rateVal);',
      '$synth.Rate = [Math]::Max(-10, [Math]::Min(10, $rateVal));',
      '$synth.Speak($env:CODERUN_TTS_TEXT);',
      '$synth.Dispose()'
    ].join(' ');

    var winEnv = Object.assign({}, process.env, {
      CODERUN_TTS_TEXT: cleanText,
      CODERUN_TTS_VOICE: voice,
      CODERUN_TTS_RATE: String(rateMultiplierToSapi(rate))
    });

    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      options: {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
        env: winEnv
      }
    };
  }

  if (platform === 'darwin') {
    var macArgs = [];
    if (voice) {
      macArgs.push('-v', voice);
    }
    macArgs.push('-r', String(rateMultiplierToMacWpm(rate)));
    macArgs.push('--', cleanText);
    return {
      command: 'say',
      args: macArgs,
      options: {
        shell: false,
        stdio: 'ignore'
      }
    };
  }

  var linuxArgs = [];
  if (voice) {
    linuxArgs.push('-v', voice);
  }
  linuxArgs.push('-s', String(rateMultiplierToEspeakWpm(rate)));
  linuxArgs.push('--', cleanText);
  return {
    command: 'espeak-ng',
    fallbackCommand: 'espeak',
    args: linuxArgs,
    options: {
      shell: false,
      stdio: 'ignore'
    }
  };
}

function terminateChildProcess(child) {
  if (!child) return;
  try {
    child.kill();
  } catch (killErr) {
    console.debug('[TTS] Non-fatal error killing TTS child:', killErr ? killErr.message : killErr);
  }
  if (process.platform === 'win32' && child.pid) {
    try {
      var killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.on('error', function onTaskkillErr() {});
    } catch (tkErr) {
      console.debug('[TTS] Non-fatal taskkill fallback error:', tkErr ? tkErr.message : tkErr);
    }
  }
}

function speakSingleUtterance(utterance) {
  return new Promise(function onSpeakPromise(resolve) {
    var runner = typeof utterance.spawnFn === 'function' ? utterance.spawnFn : spawn;
    var spec = buildTtsCommandSpec(utterance, utterance.platform);
    var settled = false;
    var triedFallback = false;

    function finishSpeak(resultPayload) {
      if (settled) return;
      settled = true;
      activeChild = null;
      resolve(resultPayload);
    }

    function launchCommand(cmdName) {
      var child = null;
      try {
        child = runner(cmdName, spec.args, spec.options);
      } catch (spawnErr) {
        if (!triedFallback && spec.fallbackCommand) {
          triedFallback = true;
          launchCommand(spec.fallbackCommand);
          return;
        }
        finishSpeak({ ok: false, error: spawnErr ? spawnErr.message : 'Failed to start TTS process' });
        return;
      }

      if (!child || typeof child.on !== 'function') {
        finishSpeak({ ok: false, error: 'TTS process handle unavailable' });
        return;
      }

      activeChild = child;

      child.on('error', function onChildError(err) {
        if (utterance.cancelled) {
          finishSpeak({ ok: false, cancelled: true });
          return;
        }
        if (err && err.code === 'ENOENT' && !triedFallback && spec.fallbackCommand) {
          triedFallback = true;
          activeChild = null;
          launchCommand(spec.fallbackCommand);
          return;
        }
        finishSpeak({ ok: false, error: err ? err.message : 'TTS playback error' });
      });

      child.on('close', function onChildClose(code) {
        if (utterance.cancelled) {
          finishSpeak({ ok: false, cancelled: true });
          return;
        }
        finishSpeak({ ok: code === 0 || code === null, exitCode: code });
      });
    }

    launchCommand(spec.command);
  });
}

async function pumpSpeechQueue() {
  if (isPumping) return;
  isPumping = true;
  try {
    while (speechQueue.length > 0) {
      var nextItem = speechQueue.shift();
      if (!nextItem || nextItem.cancelled) {
        continue;
      }
      activeUtterance = nextItem;
      activeSessionId = nextItem.sessionId || '';
      emitTtsStatus({
        status: 'speaking',
        utteranceId: nextItem.utteranceId,
        text: nextItem.text,
        sessionId: activeSessionId,
        queueLength: speechQueue.length
      }, nextItem.onStatus);

      var outcome = await speakSingleUtterance(nextItem);
      if (activeUtterance === nextItem) {
        activeUtterance = null;
      }
      if (outcome && !outcome.ok && !outcome.cancelled && outcome.error) {
        emitTtsStatus({
          status: 'error',
          utteranceId: nextItem.utteranceId,
          error: outcome.error,
          sessionId: nextItem.sessionId || ''
        }, nextItem.onStatus);
      }
    }
  } finally {
    isPumping = false;
    activeUtterance = null;
    activeSessionId = '';
    if (speechQueue.length === 0) {
      emitTtsStatus({
        status: 'idle',
        utteranceId: '',
        text: '',
        sessionId: '',
        queueLength: 0
      }, null);
    } else {
      pumpSpeechQueue();
    }
  }
}

export function enqueueSpeech(options) {
  var opts = options || {};
  var cleanText = normalizeSpokenText(opts.text);
  if (!cleanText) {
    return {
      success: false,
      queued: false,
      error: 'Spoken text is empty after normalization.'
    };
  }

  if (opts.interrupt === true) {
    clearPendingSpeech(opts.sessionId || '');
  }

  utteranceSeq += 1;
  var utteranceId = 'tts_' + Date.now() + '_' + utteranceSeq;
  var item = {
    utteranceId: utteranceId,
    text: cleanText,
    sessionId: opts.sessionId ? String(opts.sessionId) : '',
    voice: opts.voice ? String(opts.voice) : '',
    rate: clampTtsRate(opts.rate),
    spawnFn: typeof opts.spawnFn === 'function' ? opts.spawnFn : null,
    platform: opts.platform || '',
    onStatus: typeof opts.onStatus === 'function' ? opts.onStatus : null,
    cancelled: false
  };

  speechQueue.push(item);
  var queuedCount = speechQueue.length + (activeUtterance ? 1 : 0);

  if (!activeUtterance && !isPumping) {
    pumpSpeechQueue();
  } else {
    emitTtsStatus({
      status: 'speaking',
      utteranceId: activeUtterance ? activeUtterance.utteranceId : utteranceId,
      text: activeUtterance ? activeUtterance.text : cleanText,
      sessionId: activeSessionId || item.sessionId,
      queueLength: speechQueue.length
    }, item.onStatus);
  }

  return {
    success: true,
    queued: true,
    utteranceId: utteranceId,
    text: cleanText,
    queueLength: queuedCount
  };
}

function clearPendingSpeech(sessionIdFilter) {
  if (!sessionIdFilter) {
    for (var i = 0; i < speechQueue.length; i++) {
      if (speechQueue[i]) speechQueue[i].cancelled = true;
    }
    speechQueue = [];
    if (activeUtterance) {
      activeUtterance.cancelled = true;
      activeUtterance = null;
    }
    activeSessionId = '';
    if (activeChild) {
      terminateChildProcess(activeChild);
      activeChild = null;
    }
    return;
  }

  var remaining = [];
  for (var j = 0; j < speechQueue.length; j++) {
    var entry = speechQueue[j];
    if (entry && entry.sessionId === sessionIdFilter) {
      entry.cancelled = true;
    } else if (entry) {
      remaining.push(entry);
    }
  }
  speechQueue = remaining;

  if (activeUtterance && activeUtterance.sessionId === sessionIdFilter) {
    activeUtterance.cancelled = true;
    activeUtterance = null;
    if (activeSessionId === sessionIdFilter) {
      activeSessionId = '';
    }
    if (activeChild) {
      terminateChildProcess(activeChild);
      activeChild = null;
    }
  }
}

export function stopSpeech(sessionIdOptional) {
  clearPendingSpeech(sessionIdOptional ? String(sessionIdOptional) : '');
  var current = getTtsRuntimeState();
  if (!current.speaking) {
    emitTtsStatus({
      status: 'idle',
      utteranceId: '',
      text: '',
      sessionId: '',
      queueLength: 0
    }, null);
  }
  return {
    stopped: true,
    queueLength: speechQueue.length
  };
}

export function getTtsRuntimeState() {
  var hasActive = Boolean(activeUtterance && !activeUtterance.cancelled);
  var currentSessionId = hasActive
    ? (activeUtterance.sessionId || activeSessionId || '')
    : (speechQueue[0] ? (speechQueue[0].sessionId || '') : '');
  return {
    speaking: Boolean(hasActive || speechQueue.length > 0),
    activeUtterance: hasActive ? { utteranceId: activeUtterance.utteranceId, text: activeUtterance.text } : null,
    sessionId: currentSessionId,
    queueLength: speechQueue.length
  };
}

export async function disposeTtsRuntime() {
  stopSpeech('');
  statusListener = null;
}
