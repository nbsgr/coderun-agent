import * as hr from './hookHistory.js';
// conversationDeltaSync.js
// Applies host-authoritative delta upserts and explicit seq rewinds onto stored conversations without truncating history.
// Pure functions, traditional function declarations only.

import * as vm from './merge/validateMessageMutation.js';
import * as acs from './assignConversationSeq.js';
import * as cd from './conversationDeduplicator.js';
import * as ps from './preserveStoredConversations.js';
import * as wcm from './windowConversationMessages.js';
import * as rdm from './merge/resolveDeltaMessageMatch.js';

// ==========================================
// HOST-AUTHORITATIVE DELTA SYNC ENGINE
// ==========================================

var METADATA_KEYS = ['branchOrigin', 'title', 'updatedAt', 'createdAt', 'model', 'provider', 'plan', 'usage', 'compactCheckpoint', 'v2CompactionCheckpoint'];

// Filter synthetic runtime notices and inline checkpoint placeholders out of persisted deltas
function isSyntheticTransientMessage(msg) {
  if (!msg || typeof msg !== 'object') return true;
  if (msg.kind === 'checkpoint' || msg.kind === 'notice' || msg._isCompactedCheckpoint || msg.isSystemFeedback || msg.source === 'runtime_feedback') {
    return true;
  }
  return false;
}

// Compute current maximum monotonic sequence number across messages and _nextSeq
function computeMaxMessageSeq(messages, nextSeqHint) {
  var maxSeq = Math.max(0, (Number(nextSeqHint) || 1) - 1);
  if (!Array.isArray(messages)) return maxSeq;
  for (var i = 0; i < messages.length; i++) {
    var sq = messages[i] && messages[i].seq;
    if (typeof sq === 'number' && Number.isFinite(sq) && sq > maxSeq) {
      maxSeq = Math.floor(sq);
    }
  }
  return maxSeq;
}

// Build fast lookup maps for idempotent message upsert matching
function buildDeltaLookupIndices(messages) {
  var bySeq = Object.create(null);
  var byMsgId = Object.create(null);
  var byToolCallId = Object.create(null);
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (typeof m.seq === 'number' && Number.isFinite(m.seq) && m.seq > 0) {
      bySeq[Math.floor(m.seq)] = i;
    }
    if (typeof m.msgId === 'string' && m.msgId) {
      byMsgId[m.msgId] = i;
    }
    if (m.role === 'tool' && typeof m.tool_call_id === 'string' && m.tool_call_id) {
      byToolCallId[m.tool_call_id] = i;
    }
  }
  return { bySeq: bySeq, byMsgId: byMsgId, byToolCallId: byToolCallId };
}

// Merge one updated delta message onto its stored counterpart while preserving rich host fields
function mergeDeltaMessagePreservingHostData(existingMsg, incomingMsg, convId) {
  var protectedArr = ps.preserveStoredConversationToolData(
    [{ id: convId || '_delta', messages: [existingMsg] }],
    [{ id: convId || '_delta', messages: [incomingMsg] }]
  );
  var merged = (Array.isArray(protectedArr) && protectedArr[0] && Array.isArray(protectedArr[0].messages) && protectedArr[0].messages[0])
    ? Object.assign({}, protectedArr[0].messages[0])
    : Object.assign({}, existingMsg, incomingMsg);

  // Partial webview patches must preserve provider extensions and original signatures.
  merged = Object.assign({}, existingMsg, merged);
  for (var field of ['thinking', 'thinkingKey', 'reasoning_content', 'thoughtSignature', 'signatures', 'content']) {
    if (existingMsg[field] && (merged[field] == null || merged[field] === '')) merged[field] = existingMsg[field];
  }
  if (typeof existingMsg.seq === 'number' && Number.isFinite(existingMsg.seq) && existingMsg.seq > 0) {
    merged.seq = Math.floor(existingMsg.seq);
  }
  if (typeof existingMsg.msgId === 'string' && existingMsg.msgId) {
    merged.msgId = existingMsg.msgId;
  } else if (!merged.msgId && existingMsg.msgId) {
    merged.msgId = existingMsg.msgId;
  }
  merged.kind = existingMsg.kind || acs.inferMessageKind(merged);
  return merged;
}

// Check whether compactCheckpoint / v2CompactionCheckpoint must be cleared on truncateFromSeq
export function clearInvalidatedCheckpoints(convObj, cutoffSeq, keptCount) {
  if (!convObj || typeof convObj !== 'object' || !(cutoffSeq > 0)) return;
  if (convObj.compactCheckpoint && typeof convObj.compactCheckpoint === 'object') {
    var cpSeq = Number(convObj.compactCheckpoint.compactedUpToSeq) || 0;
    var cpIdx = Number(convObj.compactCheckpoint.compactedUpTo);
    if ((cpSeq > 0 && cpSeq >= cutoffSeq) || (cpSeq <= 0 && Number.isFinite(cpIdx) && Number.isFinite(keptCount) && cpIdx >= keptCount)) {
      convObj.compactCheckpoint = null;
    }
  }
  if (convObj.v2CompactionCheckpoint && typeof convObj.v2CompactionCheckpoint === 'object') {
    var v2Seq = Number(convObj.v2CompactionCheckpoint.stepFoldUpToSeq) || 0;
    if (v2Seq <= 0 || v2Seq >= cutoffSeq) {
      convObj.v2CompactionCheckpoint = null;
    }
  }
}

// Apply an explicit truncateFromSeq rewind cleanly without disturbing messages below the cutoff
function applyExplicitSeqTruncation(messages, convObj, cutoffSeq) {
  var kept = [];
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (typeof m.seq === 'number' && Number.isFinite(m.seq) && m.seq >= cutoffSeq) {
      continue;
    }
    kept.push(m);
  }
  clearInvalidatedCheckpoints(convObj, cutoffSeq, kept.length);
  return kept;
}

// Apply metadata updates, optional truncateFromSeq rewind, and idempotent upserts onto one conversation
export function applyConversationDeltaToRecord(existingConv, delta) {
  var d = delta && typeof delta === 'object' ? delta : {};
  var convId = d.conversationId || d.id || (existingConv && existingConv.id) || '';
  var nowTs = Date.now();
  var base = existingConv && typeof existingConv === 'object'
    ? Object.assign({}, wcm.stripWindowingRuntimeFields(existingConv))
    : {
      id: convId,
      title: 'New chat',
      messages: [],
      createdAt: d.createdAt || nowTs,
      updatedAt: d.updatedAt || nowTs,
      schemaVersion: 4,
      _nextSeq: 1
    };

  if (!base.id && convId) {
    base.id = convId;
  }

  for (var ki = 0; ki < METADATA_KEYS.length; ki++) {
    var mKey = METADATA_KEYS[ki];
    if (Object.prototype.hasOwnProperty.call(d, mKey) && d[mKey] !== undefined) {
      base[mKey] = d[mKey];
    }
  }

  var nextMessages = Array.isArray(base.messages) ? base.messages.slice() : [];
  if (typeof d.truncateFromSeq === 'number' && Number.isFinite(d.truncateFromSeq) && d.truncateFromSeq > 0) {
    nextMessages = applyExplicitSeqTruncation(nextMessages, base, Math.floor(d.truncateFromSeq));
  }

  var maxSeq = computeMaxMessageSeq(nextMessages, base._nextSeq);
  var indices = buildDeltaLookupIndices(nextMessages);
  var upserts = Array.isArray(d.upsertMessages) ? d.upsertMessages : [];
  var seqAssigns = [];
  var conflicts = [];

  for (var ui = 0; ui < upserts.length; ui++) {
    var inc = upserts[ui];
    if (isSyntheticTransientMessage(inc)) continue;

    var matchRes = rdm.resolveDeltaMessageMatch(indices, inc, nextMessages);
    if (matchRes.conflict) {
      console.warn('[DELTA SYNC] Conflicting upsert skipped for conv ' + convId + ':', matchRes.reason, 'seq=' + matchRes.existingSeq, 'existing=' + matchRes.existingMsgId, 'incoming=' + matchRes.incomingMsgId);
      conflicts.push({
        seq: matchRes.existingSeq,
        existingMsgId: matchRes.existingMsgId,
        incomingMsgId: matchRes.incomingMsgId,
        reason: matchRes.reason
      });
      continue;
    }

    var matchedIdx = (typeof matchRes.matched === 'number') ? matchRes.matched : -1;
    var incSeq = (typeof inc.seq === 'number' && Number.isFinite(inc.seq) && inc.seq > 0) ? Math.floor(inc.seq) : 0;

    if (matchedIdx !== -1) {
      var allowEdit = Boolean(inc.msgId) && typeof inc.content === 'string' && d.editMessageId === inc.msgId && Number.isInteger(d.baseRevision) &&
        d.baseRevision === (existingConv?.revision || 0);
      var reason = vm.validateMessageMutation(nextMessages[matchedIdx], inc, allowEdit);
      if (reason) {
        conflicts.push({ reason, incomingMsgId: inc.msgId, existingSeq: nextMessages[matchedIdx].seq });
        continue;
      }
      var mergeBase = allowEdit
        ? Object.assign({}, nextMessages[matchedIdx], { content: inc.content })
        : nextMessages[matchedIdx];
      var updatedEntry = mergeDeltaMessagePreservingHostData(mergeBase, inc, convId);
      if (inc.hookRuns) updatedEntry.hookRuns = hr.merge(mergeBase.hookRuns, inc.hookRuns);
      if (allowEdit) {
        var previous = nextMessages[matchedIdx];
        updatedEntry.content = inc.content;
        updatedEntry.contentVersions = (previous.contentVersions || []).concat([{ revision: d.baseRevision, content: previous.content }]);
      }
      nextMessages[matchedIdx] = updatedEntry;
      if (updatedEntry.msgId && updatedEntry.seq) {
        seqAssigns.push({ msgId: updatedEntry.msgId, seq: updatedEntry.seq });
      }
      continue;
    }

    // A late child update must not recreate a deleted or rewound prompt.
    if (inc.hookRuns && inc.role === 'user' && !Object.hasOwn(inc, 'content')) continue;
    var clonedNew = Object.assign({}, inc);
    var assignedSeq = (incSeq > maxSeq && !Object.prototype.hasOwnProperty.call(indices.bySeq, incSeq))
      ? incSeq
      : (maxSeq + 1);
    maxSeq = Math.max(maxSeq, assignedSeq);
    clonedNew.seq = assignedSeq;
    clonedNew.kind = acs.inferMessageKind(clonedNew);
    if (typeof clonedNew.msgId !== 'string' || !clonedNew.msgId) {
      clonedNew.msgId = 'm_' + assignedSeq;
    }

    var insertPos = nextMessages.length;
    nextMessages.push(clonedNew);
    indices.bySeq[assignedSeq] = insertPos;
    indices.byMsgId[clonedNew.msgId] = insertPos;
    if (clonedNew.role === 'tool' && typeof clonedNew.tool_call_id === 'string' && clonedNew.tool_call_id) {
      indices.byToolCallId[clonedNew.tool_call_id] = insertPos;
    }
    seqAssigns.push({ msgId: clonedNew.msgId, seq: clonedNew.seq });
  }

  var seqState = { _nextSeq: Math.max(maxSeq + 1, Number(base._nextSeq) || 1) };
  base.messages = acs.assignHostMessageSeqAndKind(nextMessages, seqState);
  base._nextSeq = seqState._nextSeq;
  base.updatedAt = Math.max(Number(base.updatedAt) || 0, Number(d.updatedAt) || nowTs);

  var deduped = cd.deduplicateConversationRecord(base, 4);
  return {
    conversation: deduped,
    seqAssigns: seqAssigns,
    conflicts: conflicts,
    totalMessageCount: Array.isArray(deduped.messages) ? deduped.messages.length : 0
  };
}
