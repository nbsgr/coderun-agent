// ==========================================
// DELTA MESSAGE IDENTITY MATCH RESOLVER
// ==========================================
// Resolves delta upserts against existing seq/msgId/tool_call_id indexes and detects identity conflicts.

function readIdentityFields(record) {
  if (!record || typeof record !== 'object') {
    return { seq: 0, msgId: '', role: '' };
  }
  var src = (record.entry && typeof record.entry === 'object') ? record.entry : record;
  var rawSeq = typeof src.seq === 'number' ? src.seq : src.s;
  var seqNum = (typeof rawSeq === 'number' && Number.isFinite(rawSeq) && rawSeq > 0) ? Math.floor(rawSeq) : 0;
  var msgIdStr = typeof src.msgId === 'string' ? src.msgId : (typeof src.id === 'string' ? src.id : '');
  var roleStr = typeof src.role === 'string' ? src.role : (typeof src.r === 'string' ? src.r : '');
  return {
    seq: seqNum,
    msgId: msgIdStr,
    role: roleStr
  };
}

function checkIdentityCompatible(existingId, incomingMsg) {
  if (existingId.msgId && incomingMsg.msgId && existingId.msgId !== incomingMsg.msgId) {
    return { ok: false, reason: 'seq_msgId_conflict' };
  }
  if (existingId.role && incomingMsg.role && existingId.role !== incomingMsg.role) {
    return { ok: false, reason: 'role_mismatch' };
  }
  return { ok: true, reason: '' };
}

// Resolve a delta upsert against lookup maps while rejecting seq/msgId/role conflicts.
export function resolveDeltaMessageMatch(indices, incomingMsg, recordList) {
  if (!indices || !incomingMsg || typeof incomingMsg !== 'object') {
    return { matched: null, conflict: false, reason: '' };
  }
  var incSeq = (typeof incomingMsg.seq === 'number' && Number.isFinite(incomingMsg.seq) && incomingMsg.seq > 0)
    ? Math.floor(incomingMsg.seq)
    : 0;
  var incMsgId = (typeof incomingMsg.msgId === 'string' && incomingMsg.msgId) ? incomingMsg.msgId : '';
  var bySeq = indices.bySeq || Object.create(null);
  var byMsgId = indices.byMsgId || Object.create(null);
  var byToolCallId = indices.byToolCallId || Object.create(null);

  if (incMsgId && Object.prototype.hasOwnProperty.call(byMsgId, incMsgId)) {
    var msgIdHit = byMsgId[incMsgId];
    var msgIdRecord = recordList ? recordList[msgIdHit] : msgIdHit;
    var msgIdFields = readIdentityFields(msgIdRecord);
    if (msgIdFields.role && incomingMsg.role && msgIdFields.role !== incomingMsg.role) {
      return {
        matched: null,
        conflict: true,
        reason: 'role_mismatch',
        existingSeq: msgIdFields.seq,
        existingMsgId: msgIdFields.msgId,
        incomingMsgId: incMsgId
      };
    }
    return { matched: msgIdHit, conflict: false, reason: '' };
  }

  if (incSeq > 0 && Object.prototype.hasOwnProperty.call(bySeq, incSeq)) {
    var seqHit = bySeq[incSeq];
    var seqRecord = recordList ? recordList[seqHit] : seqHit;
    var seqFields = readIdentityFields(seqRecord);
    var compat = checkIdentityCompatible(seqFields, incomingMsg);
    if (!compat.ok) {
      return {
        matched: null,
        conflict: true,
        reason: compat.reason,
        existingSeq: incSeq,
        existingMsgId: seqFields.msgId,
        incomingMsgId: incMsgId
      };
    }
    return { matched: seqHit, conflict: false, reason: '' };
  }

  if (incomingMsg.role === 'tool' && typeof incomingMsg.tool_call_id === 'string' && incomingMsg.tool_call_id && Object.prototype.hasOwnProperty.call(byToolCallId, incomingMsg.tool_call_id)) {
    var toolHit = byToolCallId[incomingMsg.tool_call_id];
    var toolRecord = recordList ? recordList[toolHit] : toolHit;
    var toolFields = readIdentityFields(toolRecord);
    var toolCompat = checkIdentityCompatible(toolFields, incomingMsg);
    if (!toolCompat.ok) {
      return {
        matched: null,
        conflict: true,
        reason: toolCompat.reason,
        existingSeq: toolFields.seq,
        existingMsgId: toolFields.msgId,
        incomingMsgId: incMsgId
      };
    }
    return { matched: toolHit, conflict: false, reason: '' };
  }

  return { matched: null, conflict: false, reason: '' };
}
