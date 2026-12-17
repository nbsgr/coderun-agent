// ==========================================
// COMPARE NORMALIZED ITERATIONS WITH INDEPENDENT STREAM EVIDENCE
// ==========================================
import * as rp from '../subagents/replayChildText.js';
import * as tp from './thinkTagParser.js';

// Reconstruct text independently, removing only confirmed JSON tool markup.
export function resolveStreamEvidence(chunks, snapshot, calls, iteration) {
  var stream = rp.replayChildText(chunks || []);
  var names = [];
  for (var name of snapshot?.fallbackCalls || []) names.push({ name });
  if (!names.length && !snapshot?.content) {
    for (var call of calls || []) {
      if (call.function?.name) names.push(call.function);
    }
  }
  if (names.length && stream.content && stream.content !== snapshot?.content) {
    var fallback = tp.extractFallbackToolCalls(stream.content, names, iteration);
    if (fallback && fallback.cleanedContent === (snapshot?.content || '')) stream.content = fallback.cleanedContent;
  }
  // Retain conflicting versions separately. A shorter prefix cannot erase its suffix.
  var result = {};
  for (var key of ['content', 'thinking']) {
    var normalized = snapshot?.[key] || '';
    var raw = stream[key];
    result[key] = raw || normalized;
    if (normalized && normalized.startsWith(raw)) result[key] = normalized;
    else if (normalized && !raw.startsWith(normalized)) {
      result.alternate ||= {};
      result.alternate[key] = normalized;
    }
  }
  return result;
}
