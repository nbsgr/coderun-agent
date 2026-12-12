// ==========================================
// COMPACTION GROUPING & RAW TOKEN ESTIMATOR
// ==========================================

import * as pt from '../../../tools/shared/pairConversationToolCalls.js';
import * as te from '../../../manager/agent/tokenEstimator.js';

// Estimate raw message tokens including JSON wrapper overhead without inflating base64 images (T7)
export function estimateMessageRawTokens(msg) {
  if (!msg || typeof msg !== 'object') return 6;
  var rawContent = msg.content !== undefined ? msg.content : (msg.role === 'assistant' ? null : '');
  var strippedContent = te.stripContentImagesForEstimate(rawContent);
  var wireObj = {
    role: msg.role || 'user',
    content: strippedContent.content
  };
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    wireObj.tool_calls = msg.tool_calls;
  }
  if (msg.tool_call_id) wireObj.tool_call_id = msg.tool_call_id;
  if (msg.name || msg.tool_name) wireObj.name = msg.name || msg.tool_name;
  if (msg.reasoning_content) wireObj.reasoning_content = msg.reasoning_content;
  else if (msg.thinking) wireObj.thinking = msg.thinking;
  else if (msg.thought) wireObj.thought = msg.thought;

  var chars = JSON.stringify(wireObj).length;
  var rawImagesCount = Array.isArray(msg.images) ? msg.images.length : (msg.image ? 1 : 0);
  var imgCount = Math.max(strippedContent.imageCount, rawImagesCount);
  return Math.ceil((chars + 2) / 2.6) + (imgCount * 1500);
}

// Group immutable conversation messages cleanly by real user prompts (ignoring notices/checkpoints)
export function groupHistoryTurns(history) {
  var list = Array.isArray(history) ? history : [];
  var groups = [];
  var current = null;

  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg || typeof msg !== 'object' || msg.role === 'system') continue;
    var kind = msg.kind || (msg.role === 'user' ? 'user' : msg.role);
    if (kind === 'checkpoint' || msg._isCompactedCheckpoint) continue;

    var msgSeq = (typeof msg.seq === 'number' && Number.isFinite(msg.seq)) ? msg.seq : (i + 1);
    var cloned = Object.assign({}, msg, { seq: msgSeq, kind: kind });
    if (Array.isArray(msg.tool_calls)) {
      cloned.tool_calls = msg.tool_calls.map(function copyTc(tc) {
        return tc && typeof tc === 'object'
          ? Object.assign({}, tc, { function: tc.function ? Object.assign({}, tc.function) : undefined })
          : tc;
      });
    }
    if (msg.result && typeof msg.result === 'object') {
      cloned.result = Object.assign({}, msg.result);
    }

    if (msg.role === 'user' && kind === 'user') {
      current = {
        groupIndex: groups.length,
        startSeq: msgSeq,
        endSeq: msgSeq,
        userMsg: cloned,
        messages: [cloned],
        isActiveGroup: false
      };
      groups.push(current);
    } else {
      if (!current) {
        current = {
          groupIndex: groups.length,
          startSeq: msgSeq,
          endSeq: msgSeq,
          userMsg: null,
          messages: [],
          isActiveGroup: false
        };
        groups.push(current);
      }
      current.messages.push(cloned);
      if (msgSeq > current.endSeq) current.endSeq = msgSeq;
    }
  }

  if (groups.length > 0) {
    groups[groups.length - 1].isActiveGroup = true;
  }
  return groups;
}

// Split a single turn group into opening prompt and ordered assistant+tool exchanges with legacy fallback pairing
export function splitGroupExchanges(group) {
  var msgs = (group && Array.isArray(group.messages)) ? group.messages : [];
  var openingPrompt = (group && group.userMsg) ? group.userMsg : null;
  var pairs = pt.pairGroupToolResults(msgs);
  var pairsByAsstIdx = {};
  var pairedToolIndices = {};

  for (var p = 0; p < pairs.length; p++) {
    var pair = pairs[p];
    if (!pairsByAsstIdx[pair.assistantMsgIndex]) {
      pairsByAsstIdx[pair.assistantMsgIndex] = [];
    }
    pairsByAsstIdx[pair.assistantMsgIndex].push(pair);
    if (pair.toolMsgIndex !== -1) {
      pairedToolIndices[pair.toolMsgIndex] = true;
    }
  }

  var exchanges = [];
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i];
    if (!m || m === openingPrompt) continue;
    if (m.role === 'tool' && pairedToolIndices[i]) continue;

    var exStart = m.seq || 0;
    var exEnd = exStart;
    var exPairs = (m.role === 'assistant' && pairsByAsstIdx[i]) ? pairsByAsstIdx[i] : [];
    var exMessages = [m];
    var exTokens = estimateMessageRawTokens(m);

    for (var pi = 0; pi < exPairs.length; pi++) {
      var tp = exPairs[pi];
      if (tp.toolMsg) {
        exMessages.push(tp.toolMsg);
        exTokens += estimateMessageRawTokens(tp.toolMsg);
        if ((tp.toolMsg.seq || 0) > exEnd) exEnd = tp.toolMsg.seq;
      }
    }

    exchanges.push({
      startSeq: exStart,
      endSeq: exEnd,
      hasToolCalls: Boolean(m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0),
      assistantMsg: m.role === 'assistant' ? m : null,
      pairs: exPairs,
      messages: exMessages,
      rawTokens: exTokens
    });
  }

  return { openingPrompt: openingPrompt, exchanges: exchanges };
}
