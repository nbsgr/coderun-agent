// transcriptState.js
// Manages streaming incremental transcript accumulation across partial and final ASR segments.
// Pure functions, traditional function declarations only.

// ==========================================
// DICTATION TRANSCRIPT ACCUMULATOR
// ==========================================

export function createTranscriptState() {
  return {
    finalizedText: '',
    partialText: ''
  };
}

function joinTranscriptParts(left, right) {
  if (!left) return right || '';
  if (!right) return left;
  if (/\s$/.test(left) || /^\s/.test(right)) return left + right;
  return left + ' ' + right;
}

export function getCumulativeTranscript(state) {
  return joinTranscriptParts(state.finalizedText, state.partialText.trim());
}

export function applyTranscriptionResult(state, result) {
  var content = result && Array.isArray(result.content) ? result.content[0] : null;
  var text = content ? String(content.text || content.transcript || '') : '';

  if (result && result.is_final) {
    var finalText = text.trim();
    if (finalText) {
      state.finalizedText = joinTranscriptParts(state.finalizedText, finalText);
    }
    state.partialText = '';
    return {
      text: getCumulativeTranscript(state),
      delta: finalText,
      isFinal: true
    };
  }

  state.partialText += text;
  return {
    text: getCumulativeTranscript(state),
    delta: text,
    isFinal: false
  };
}
