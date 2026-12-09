// ==========================================
// STAGE 3: INTER-TOOL NARRATION COMPACTOR
// ==========================================

import * as fh from '../../../tools/shared/formatHeadTailSnippet.js';
import * as cc from '../config/compactionConstants.js';
import * as gh from './compactionGroupHelpers.js';

// Compact inter-tool assistant chatter up to narrationSeq while keeping each turn's final assistant reply intact
export function applyStage3Narration(groups, narrationFrontierSeq, protectedTailStartSeq, rawCounter) {
  var C = cc.COMPACTION_CONSTANTS;
  var maxAppliedSeq = Number(narrationFrontierSeq) || 0;
  var maxNarrationChars = C.NARRATION_HEAD + C.NARRATION_TAIL + 45;
  var list = Array.isArray(groups) ? groups : [];

  for (var gi = 0; gi < list.length; gi++) {
    var group = list[gi];
    if (!group || !Array.isArray(group.messages)) continue;

    // Locate final assistant message index in group so concluding summaries are never clipped in Stage 3
    var finalAsstIdx = -1;
    for (var fi = group.messages.length - 1; fi >= 0; fi--) {
      if (group.messages[fi] && group.messages[fi].role === 'assistant' && (!group.messages[fi].tool_calls || group.messages[fi].tool_calls.length === 0)) {
        finalAsstIdx = fi;
        break;
      }
    }

    for (var mi = 0; mi < group.messages.length; mi++) {
      var msg = group.messages[mi];
      if (!msg || msg.role !== 'assistant' || mi === finalAsstIdx) continue;
      var seq = msg.seq || 0;
      if (seq > maxAppliedSeq) continue;
      if (group.isActiveGroup && seq >= protectedTailStartSeq) continue;
      if (typeof msg.content !== 'string' || msg.content.length <= maxNarrationChars) continue;

      var beforeTok = gh.estimateMessageRawTokens(msg);
      msg.content = fh.formatHeadTailSnippet(msg.content, maxNarrationChars, 'narration');
      var afterTok = gh.estimateMessageRawTokens(msg);
      if (rawCounter) {
        rawCounter.deltaTokens += (afterTok - beforeTok);
      }
    }
  }

  return { narrationSeq: maxAppliedSeq };
}
