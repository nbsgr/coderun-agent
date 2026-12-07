// ==========================================
// SPEAK (OS TTS) TOOL
// ==========================================

import * as tm from '../../manager/ttsManager.js';

// Enqueue spoken audio output via OS Text-to-Speech without blocking
export async function* speakTool(args, context) {
  var rawText = args && args.text !== undefined ? String(args.text) : '';
  if (!rawText.trim()) {
    yield { type: 'tool_result', tool: 'speak', success: false, message: 'Missing required parameter: text' };
    return;
  }

  var liveCfg = (context && context.config) || {};
  if (liveCfg.enableTts === false) {
    yield {
      type: 'tool_result',
      tool: 'speak',
      success: false,
      muted: true,
      message: 'Voice output (TTS) is currently muted by the user.'
    };
    return;
  }

  if (context && context.signal && (context.signal.stopped || context.signal.aborted)) {
    yield { type: 'tool_result', tool: 'speak', success: false, cancelled: true, message: 'Cancelled.' };
    return;
  }

  var preview = rawText.trim().length > 70 ? rawText.trim().substring(0, 70) + '...' : rawText.trim();
  yield { type: 'action', action: 'Speaking: "' + preview + '"' };

  var outcome = tm.enqueueSpeech({
    text: rawText,
    interrupt: Boolean(args && args.interrupt),
    sessionId: (context && context.sessionId) || '',
    voice: liveCfg.ttsVoice || '',
    rate: liveCfg.ttsRate !== undefined ? liveCfg.ttsRate : 1.0,
    spawnFn: (context && typeof context.ttsSpawnFn === 'function') ? context.ttsSpawnFn : undefined,
    platform: (context && context.ttsPlatform) ? context.ttsPlatform : undefined
  });

  if (!outcome || !outcome.success) {
    yield {
      type: 'tool_result',
      tool: 'speak',
      success: false,
      message: (outcome && outcome.error) || 'Failed to queue speech output.'
    };
    return;
  }

  yield {
    type: 'tool_result',
    tool: 'speak',
    success: true,
    utteranceId: outcome.utteranceId,
    spokenText: outcome.text,
    queued: true,
    queueLength: outcome.queueLength,
    message: 'Spoken aloud via OS TTS: "' + outcome.text + '"'
  };
}
