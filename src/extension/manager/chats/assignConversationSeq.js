// ==========================================
// HOST-SIDE MESSAGE SEQ & KIND STAMPER
// ==========================================

// Determine structured message kind from explicit tags or legacy runtime/checkpoint markers
export function inferMessageKind(msg) {
  if (!msg || typeof msg !== 'object') return 'user';
  if (msg.kind === 'notice' || msg.kind === 'checkpoint' || msg.kind === 'user' || msg.kind === 'assistant' || msg.kind === 'tool') {
    return msg.kind;
  }
  if (msg.role === 'assistant') return 'assistant';
  if (msg.role === 'tool') return 'tool';

  // Map legacy runtime feedback nudges and system observations strictly to 'notice'
  var contentText = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (
    msg.isSystemFeedback === true ||
    msg.source === 'runtime_feedback' ||
    msg.source === 'subagent_result' ||
    msg.source === 'tool_visual_observation' ||
    contentText.indexOf('[SYSTEM RUNTIME NOTICE:') === 0
  ) {
    return 'notice';
  }
  if (msg._isCompactedCheckpoint === true || contentText.indexOf('## COMPACTED CONTEXT CHECKPOINT') === 0) {
    return 'checkpoint';
  }
  return 'user';
}

// Stamp monotonic host seq and structured kind onto messages without altering existing valid seqs
export function assignHostMessageSeqAndKind(messages, convSeqState) {
  if (!Array.isArray(messages)) return [];
  var state = (convSeqState && typeof convSeqState === 'object') ? convSeqState : { _nextSeq: 1 };

  // Find highest valid seq currently present so newly appended messages continue strictly upwards
  var highestExisting = 0;
  for (var scan = 0; scan < messages.length; scan++) {
    var existingSeq = messages[scan] && messages[scan].seq;
    if (typeof existingSeq === 'number' && Number.isFinite(existingSeq) && existingSeq > highestExisting) {
      highestExisting = Math.floor(existingSeq);
    }
  }
  var nextSeq = Math.max(1, Number(state._nextSeq) || 1, highestExisting + 1);

  var seenSeqs = {};
  var seenMsgIds = Object.create(null);
  var result = [];
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (!msg || typeof msg !== 'object') {
      result.push(msg);
      continue;
    }

    var cloned = Object.assign({}, msg);
    cloned.kind = inferMessageKind(cloned);

    var curSeq = cloned.seq;
    var hasUniqueValidSeq = (
      typeof curSeq === 'number' &&
      Number.isFinite(curSeq) &&
      curSeq > 0 &&
      Math.floor(curSeq) === curSeq &&
      !Object.prototype.hasOwnProperty.call(seenSeqs, curSeq)
    );

    if (hasUniqueValidSeq) {
      seenSeqs[curSeq] = true;
    } else {
      while (Object.prototype.hasOwnProperty.call(seenSeqs, nextSeq)) {
        nextSeq++;
      }
      cloned.seq = nextSeq;
      seenSeqs[nextSeq] = true;
      nextSeq++;
    }

    var curMsgId = typeof cloned.msgId === 'string' ? cloned.msgId.trim() : '';
    if (!curMsgId || Object.prototype.hasOwnProperty.call(seenMsgIds, curMsgId)) {
      curMsgId = 'm_' + cloned.seq;
      var suffix = i;
      while (Object.prototype.hasOwnProperty.call(seenMsgIds, curMsgId)) {
        curMsgId = 'm_' + cloned.seq + '_' + suffix++;
      }
    }
    cloned.msgId = curMsgId;
    seenMsgIds[curMsgId] = true;
    result.push(cloned);
  }

  state._nextSeq = nextSeq;
  return result;
}
