// ==========================================
// STAGE 1: THINKING / REASONING COMPACTOR
// ==========================================

import * as gh from './compactionGroupHelpers.js';

// Strip obsolete reasoning/thinking tokens from historical or eligible non-active messages safely
export function applyStage1Reasoning(groups, reasoningFrontier, providerCaps, rawCounter) {
  var list = Array.isArray(groups) ? groups : [];
  var caps = providerCaps || {};
  var maxSeqApplied = Number(reasoningFrontier) || 0;

  for (var gi = 0; gi < list.length; gi++) {
    var group = list[gi];
    if (!group || !Array.isArray(group.messages)) continue;

    // Never strip active-chain reasoning/thoughtSignature when provider requires active reasoning continuity
    if (group.isActiveGroup && caps.requiresActiveChainReasoning !== false) {
      continue;
    }

    for (var mi = 0; mi < group.messages.length; mi++) {
      var msg = group.messages[mi];
      if (!msg || msg.role !== 'assistant') continue;
      if (group.isActiveGroup && mi === group.messages.length - 1) continue;

      var beforeTokens = gh.estimateMessageRawTokens(msg);
      var stripped = false;
      if (msg.thinking) { delete msg.thinking; stripped = true; }
      if (msg.reasoning_content) { delete msg.reasoning_content; stripped = true; }
      if (msg.reasoning) { delete msg.reasoning; stripped = true; }
      if (msg.thought) { delete msg.thought; stripped = true; }
      if (!group.isActiveGroup && msg.thoughtSignature && caps.requiresActiveChainReasoning !== true) {
        delete msg.thoughtSignature;
      }

      if (stripped) {
        var afterTokens = gh.estimateMessageRawTokens(msg);
        if (rawCounter) {
          rawCounter.deltaTokens -= Math.max(0, beforeTokens - afterTokens);
        }
      }
      if ((msg.seq || 0) > maxSeqApplied) {
        maxSeqApplied = msg.seq;
      }
    }
  }

  return { reasoningSeq: maxSeqApplied };
}
