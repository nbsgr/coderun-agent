// ==========================================
// IMMUTABLE UI HISTORY MIRROR SERVICE
// ==========================================

import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';
import * as acs from '../chats/assignConversationSeq.js';
import * as wg from './wireCompactionMarkerGuard.js';

var ACTIVE_MIRROR_ARCHIVE_THRESHOLD_BYTES = 8388608;
var ACTIVE_MIRROR_ARCHIVE_THRESHOLD_MESSAGES = 160;

// Deep-clone message tool_calls and result so prompt trimming never mutates saved UI history
function cloneMessageSafely(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  var cloned = Object.assign({}, msg);
  if (Array.isArray(msg.tool_calls)) {
    var copiedCalls = [];
    for (var i = 0; i < msg.tool_calls.length; i++) {
      var tc = msg.tool_calls[i];
      if (!tc || typeof tc !== 'object') {
        copiedCalls.push(tc);
      } else {
        copiedCalls.push(Object.assign({}, tc, {
          function: tc.function ? Object.assign({}, tc.function) : undefined
        }));
      }
    }
    cloned.tool_calls = copiedCalls;
  }
  if (msg.result && typeof msg.result === 'object') {
    cloned.result = Object.assign({}, msg.result);
  }
  if (Array.isArray(msg.mediaList)) {
    var copiedMedia = [];
    for (var mi = 0; mi < msg.mediaList.length; mi++) {
      copiedMedia.push(msg.mediaList[mi] && typeof msg.mediaList[mi] === 'object' ? Object.assign({}, msg.mediaList[mi]) : msg.mediaList[mi]);
    }
    cloned.mediaList = copiedMedia;
  }
  return cloned;
}

// Detect compacted or pre-flight trimmed wire summaries so they never overwrite full UI tool outputs
function isCompactedOrTrimmedToolStub(msg) {
  return wg.isCompactedFoldOrStubMessage(msg) || wg.isCompactedWireText(msg && msg.content);
}

// Seed immutableUiMessages from raw untouched history before buildMessages compacts LLM prompt messages
export function seedImmutableUiHistory(sessionCtx, rawHistory) {
  if (!sessionCtx || !Array.isArray(rawHistory) || rawHistory.length === 0) return [];
  var seeded = [];
  for (var i = 0; i < rawHistory.length; i++) {
    var rawMsg = rawHistory[i];
    if (!rawMsg || rawMsg.role === 'system' || rawMsg._isPreFlightNotice) continue;
    if (rawMsg.kind === 'notice' || rawMsg.isSystemFeedback || rawMsg.source === 'runtime_feedback') continue;


    if (rawMsg.kind === 'checkpoint' || rawMsg._isCompactedCheckpoint) {
      if (rawMsg._hasCompactedCheckpointPrefix && typeof rawMsg._originalUserContent === 'string') {
        var restored = cloneMessageSafely(rawMsg);
        restored.content = rawMsg._originalUserContent;
        delete restored._hasCompactedCheckpointPrefix;
        delete restored._originalUserContent;
        delete restored._isCompactedCheckpoint;
        seeded.push(restored);
      }
      continue;
    }
    seeded.push(cloneMessageSafely(rawMsg));
  }
  if (!sessionCtx._hostSeqState || typeof sessionCtx._hostSeqState !== 'object') {
    sessionCtx._hostSeqState = { _nextSeq: 1 };
  }
  seeded = acs.assignHostMessageSeqAndKind(seeded, sessionCtx._hostSeqState);
  sessionCtx.immutableUiMessages = seeded;
  if (rawHistory && rawHistory.length > 0) {
    var firstSeedSeq = (seeded[0] && typeof seeded[0].seq === 'number') ? seeded[0].seq : 0;
    if (firstSeedSeq > 1 || (sessionCtx.v2CompactionRecord && ((sessionCtx.v2CompactionRecord.ledgerSnapshot && sessionCtx.v2CompactionRecord.ledgerSnapshot.upToSeq > 0) || (sessionCtx.v2CompactionRecord.stepFoldSnapshot && sessionCtx.v2CompactionRecord.stepFoldSnapshot.upToSeq > 0)))) {
      sessionCtx._isTailHydratedHistory = true;
    }
  }
  return seeded;
}

// Seed the active userPrompt into immutableUiMessages once at turn start when not already present at the tail
export function ensureTurnUserPromptInMirror(sessionCtx, userPrompt, opts) {
  if (!sessionCtx || !userPrompt) return null;
  if (!Array.isArray(sessionCtx.immutableUiMessages)) {
    sessionCtx.immutableUiMessages = [];
  }
  var mirror = sessionCtx.immutableUiMessages;
  var lastUser = null;
  for (var i = mirror.length - 1; i >= 0; i--) {
    var item = mirror[i];
    if (item && item.role === 'user' && item.kind !== 'notice' && item.kind !== 'checkpoint' && !item.isSystemFeedback) {
      lastUser = item;
      break;
    }
  }
  var targetText = String(userPrompt).trim();
  if (lastUser && (opts && opts.msgId ? lastUser.msgId === opts.msgId : mirror.at(-1) === lastUser && typeof lastUser.content === 'string' && lastUser.content.trim() === targetText)) {
    if (sessionCtx.agentIdentity?.agentType === 'subagent') {
      if (opts?.images?.length) lastUser.images = opts.images.slice();
      if (opts?.attachments?.length) lastUser.attachments = opts.attachments.slice();
    }
    return lastUser;
  }
  var o = opts || {};
  var userEntry = {
    msgId: o.msgId,
    role: 'user',
    kind: 'user',
    content: String(userPrompt),
    model: o.model || '',
    provider: o.provider || ''
  };
  if (Array.isArray(o.images) && o.images.length > 0) {
    userEntry.images = o.images.slice();
  }
  if (o.attachments?.length) userEntry.attachments = o.attachments.slice();
  if (!sessionCtx._hostSeqState || typeof sessionCtx._hostSeqState !== 'object') {
    sessionCtx._hostSeqState = { _nextSeq: 1 };
  }
  var stamped = acs.assignHostMessageSeqAndKind([userEntry], sessionCtx._hostSeqState)[0];
  mirror.push(stamped);
  return stamped;
}

// Estimate the active mirror footprint without allocating a serialized copy of large tool outputs.
export function estimateImmutableUiHistoryBytes(messages) {
  if (!Array.isArray(messages)) return 0;
  var totalBytes = 0;
  for (var mi = 0; mi < messages.length; mi++) {
    var pending = [messages[mi]];
    var visited = new WeakSet();
    while (pending.length > 0) {
      var value = pending.pop();
      if (typeof value === 'string') {
        totalBytes += value.length * 2;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        totalBytes += 8;
      } else if (value && typeof value === 'object' && !visited.has(value)) {
        visited.add(value);
        var keys = Object.keys(value);
        totalBytes += Array.isArray(value) ? 24 : 32;
        for (var ki = 0; ki < keys.length; ki++) {
          totalBytes += keys[ki].length * 2;
          pending.push(value[keys[ki]]);
        }
      }
    }
  }
  return totalBytes;
}

// Keep active-run history bounded by either message count or estimated payload size.
export function shouldArchiveImmutableUiHistory(sessionCtx) {
  var messages = sessionCtx && sessionCtx.immutableUiMessages;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  return messages.length > ACTIVE_MIRROR_ARCHIVE_THRESHOLD_MESSAGES ||
    estimateImmutableUiHistoryBytes(messages) >= ACTIVE_MIRROR_ARCHIVE_THRESHOLD_BYTES;
}

// Safely remove already-archived compacted prefix messages from immutableUiMessages while preserving turn anchors
export function pruneCompactedImmutableMirrorEntries(sessionCtx, maxSafeCutSeq, keepTurnAnchorSeq) {
  if (!sessionCtx || !Array.isArray(sessionCtx.immutableUiMessages) || maxSafeCutSeq <= 0) {
    return 0;
  }
  var mirror = sessionCtx.immutableUiMessages;

  var keepSet = Object.create(null);
  if (typeof keepTurnAnchorSeq === 'number' && keepTurnAnchorSeq > 0) {
    keepSet[keepTurnAnchorSeq] = true;
  }
  var cutIdx = -1;
  for (var i = 0; i < mirror.length; i++) {
    var m = mirror[i];
    var mSeq = (m && typeof m.seq === 'number') ? m.seq : 0;
    if (mSeq <= 0 || mSeq > maxSafeCutSeq) {
      cutIdx = i;
      break;
    }
  }
  if (cutIdx === -1) {
    cutIdx = mirror.length;
  }
  if (cutIdx <= 0) return 0;

  // Never cut mid-turn onto a dangling tool message; keep whole prefix up to first non-tool message past cutSeq
  while (cutIdx < mirror.length && mirror[cutIdx] && mirror[cutIdx].role === 'tool') {
    cutIdx++;
  }
  if (cutIdx <= 0) return 0;

  var nextMirror = [];
  var removedCount = 0;
  for (var j = 0; j < cutIdx; j++) {
    var item = mirror[j];
    var itemSeq = (item && typeof item.seq === 'number') ? item.seq : 0;
    if (item && itemSeq > 0 && keepSet[itemSeq]) {
      nextMirror.push(item);
    } else {
      removedCount++;
    }
  }
  for (var k = cutIdx; k < mirror.length; k++) {
    nextMirror.push(mirror[k]);
  }
  if (removedCount > 0) {
    sessionCtx.immutableUiMessages = nextMirror;
    sessionCtx._isTailHydratedHistory = true;
  }
  return removedCount;
}

// Merge updated tool message without overwriting full un-trimmed output or pending->done transitions
function mergePreservedToolMessage(existingMsg, incomingMsg) {
  var next = cloneMessageSafely(incomingMsg);
  var incomingTrimmedOrStub = isCompactedOrTrimmedToolStub(next);
  var existingPending = Boolean(existingMsg.result && (existingMsg.result.status === 'pending' || existingMsg.result.status === 'running'));
  var existingRich = Boolean(
    typeof existingMsg.content === 'string' &&
    existingMsg.content.length > 0 &&
    !isCompactedOrTrimmedToolStub(existingMsg)
  );

  // Never let LLM compaction stubs or pre-flight trimming shorten captured UI tool outputs
  if (incomingTrimmedOrStub && existingRich) {
    next.content = existingMsg.content;
  } else if (!next.content && existingRich) {
    next.content = existingMsg.content;
  }
  if (existingMsg.tool_call_id) {
    next.tool_call_id = existingMsg.tool_call_id;
  }
  if (!next.tool_name && existingMsg.tool_name) {
    next.tool_name = existingMsg.tool_name;
  }
  if (!next.result && existingMsg.result && (!existingPending || incomingTrimmedOrStub)) {
    next.result = Object.assign({}, existingMsg.result);
  }
  if (!next.media && existingMsg.media) {
    next.media = Object.assign({}, existingMsg.media);
  }
  if (!next.mediaList && Array.isArray(existingMsg.mediaList)) {
    next.mediaList = existingMsg.mediaList.slice();
  }
  if (typeof existingMsg.seq === 'number' && Number.isFinite(existingMsg.seq)) {
    next.seq = existingMsg.seq;
    if (existingMsg.msgId) next.msgId = existingMsg.msgId;
  }
  if (existingMsg.kind) {
    next.kind = existingMsg.kind;
  }
  delete next._isHistoricalCompactedStub;
  return next;
}

// Reconcile runtime messages into an immutable append/upsert mirror protected from LLM context eviction
export function syncImmutableUiHistory(sessionCtx, cleanMessages, sourceRefs) {
  if (!sessionCtx || !Array.isArray(cleanMessages)) {
    return Array.isArray(cleanMessages) ? cleanMessages : [];
  }
  if (!Array.isArray(sessionCtx.immutableUiMessages)) {
    sessionCtx.immutableUiMessages = [];
  }
  if (!sessionCtx._mirrorSeqBySourceRef || typeof sessionCtx._mirrorSeqBySourceRef.get !== 'function') {
    sessionCtx._mirrorSeqBySourceRef = new WeakMap();
  }
  var seqBySourceRef = sessionCtx._mirrorSeqBySourceRef;
  var mirror = sessionCtx.immutableUiMessages;

  // Build quick lookup maps by seq, tool_call_id, assistant tool_call IDs, and ordered real user prompts
  var toolIndexById = Object.create(null);
  var asstIndexByCallId = Object.create(null);
  var seqIndexBySeq = {};
  var mirrorUsers = [];
  var lastMirrorUserIdx = -1;
  for (var mi = 0; mi < mirror.length; mi++) {
    var mItem = mirror[mi];
    if (!mItem) continue;
    if (typeof mItem.seq === 'number' && Number.isFinite(mItem.seq) && mItem.seq > 0) {
      seqIndexBySeq[mItem.seq] = mi;
    }
    if (mItem.role === 'user' && mItem.kind !== 'notice' && mItem.kind !== 'checkpoint' && !mItem.isSystemFeedback) {
      mirrorUsers.push({ idx: mi, msg: mItem });
      lastMirrorUserIdx = mi;
    } else if (mItem.role === 'tool' && mItem.tool_call_id) {
      toolIndexById[mItem.tool_call_id] = mi;
    } else if (mItem.role === 'assistant' && Array.isArray(mItem.tool_calls)) {
      for (var tci = 0; tci < mItem.tool_calls.length; tci++) {
        var existingTcId = mItem.tool_calls[tci] && mItem.tool_calls[tci].id;
        if (existingTcId) {
          asstIndexByCallId[existingTcId] = mi;
        }
      }
    }
  }

  // Upsert clean messages into mirror in order so evicted or compacted turns never overwrite full history
  var isCompactedView = Boolean(sessionCtx.contextCompacted || sessionCtx.contextEvicted || sessionCtx._isTailHydratedHistory);
  var wireToOrig = (sessionCtx._wireIdToOrigId && typeof sessionCtx._wireIdToOrigId === 'object') ? sessionCtx._wireIdToOrigId : {};
  var seenCleanUsers = 0;
  for (var ri = 0; ri < cleanMessages.length; ri++) {
    var msg = cleanMessages[ri];
    if (!msg) continue;
    var rawSrcRef = (Array.isArray(sourceRefs) && sourceRefs[ri] && typeof sourceRefs[ri] === 'object')
      ? sourceRefs[ri]
      : null;
    var trackedSeq = (rawSrcRef && seqBySourceRef.get(rawSrcRef)) || 0;
    var msgSeq = (typeof msg.seq === 'number' && Number.isFinite(msg.seq) && msg.seq > 0)
      ? msg.seq
      : trackedSeq;
    if (msg._isCompactedFoldGroup || (typeof msg.content === 'string' && msg.content.trim().indexOf('[Earlier steps in this task (') === 0)) {
      continue;
    }

    if (msg.role === 'tool') {
      // Projected and live arrays have different offsets. Never match tools by position.
      var matchedToolIdx = -1;
      var canonicalToolId = (msg.tool_call_id && wireToOrig[msg.tool_call_id]) ? wireToOrig[msg.tool_call_id] : msg.tool_call_id;
      if (canonicalToolId && Object.prototype.hasOwnProperty.call(toolIndexById, canonicalToolId)) {
        matchedToolIdx = toolIndexById[canonicalToolId];
      } else if (!canonicalToolId && msgSeq > 0 && mirror[seqIndexBySeq[msgSeq]]?.role === 'tool' && !mirror[seqIndexBySeq[msgSeq]].tool_call_id) {
        matchedToolIdx = seqIndexBySeq[msgSeq];
      }
      if (matchedToolIdx !== -1) {
        mirror[matchedToolIdx] = mergePreservedToolMessage(mirror[matchedToolIdx], msg);
        if (rawSrcRef && mirror[matchedToolIdx] && typeof mirror[matchedToolIdx].seq === 'number') {
          seqBySourceRef.set(rawSrcRef, mirror[matchedToolIdx].seq);
        }
        continue;
      }
      if (isCompactedView && isCompactedOrTrimmedToolStub(msg)) {
        continue;
      }
    }

    if (msg.role === 'assistant') {
      var matchedAsstIdx = -1;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        var rawFirstId = msg.tool_calls[0] && msg.tool_calls[0].id;
        var firstId = (rawFirstId && wireToOrig[rawFirstId]) ? wireToOrig[rawFirstId] : rawFirstId;
        if (firstId && Object.prototype.hasOwnProperty.call(asstIndexByCallId, firstId)) {
          matchedAsstIdx = asstIndexByCallId[firstId];
        }
      }
      var previousAssistant = mirror[seqIndexBySeq[msgSeq]];
      if (matchedAsstIdx === -1 && msgSeq > 0 && previousAssistant?.role === 'assistant' &&
          !msg.tool_calls?.length && !previousAssistant.tool_calls?.length) {
        matchedAsstIdx = seqIndexBySeq[msgSeq];
      }
      if (matchedAsstIdx !== -1) {
        mirror[matchedAsstIdx] = cloneMessageSafely(
          wg.mergePreservedAssistantMessage(mirror[matchedAsstIdx], msg, wireToOrig, isCompactedView)
        );
        if (rawSrcRef && mirror[matchedAsstIdx] && typeof mirror[matchedAsstIdx].seq === 'number') {
          seqBySourceRef.set(rawSrcRef, mirror[matchedAsstIdx].seq);
        }
        continue;
      }
      // Never duplicate or append a Stage 3/6 trimmed assistant artifact from a compacted wire array
      if (wg.isCompactedWireText(msg.content) || wg.hasTrimmedToolCallArgs(msg)) {
        continue;
      }
      if (!sessionCtx.journal && !msg.iteration && !msg.tool_calls?.length) {
        var searchFloor = isCompactedView ? 0 : Math.max(0, lastMirrorUserIdx + 1);
        var matchedPlainIdx = -1;
        for (var ai = mirror.length - 1; ai >= searchFloor; ai--) {
          if (mirror[ai] && mirror[ai].role === 'assistant' && (!Array.isArray(mirror[ai].tool_calls) || mirror[ai].tool_calls.length === 0) && mirror[ai].content === msg.content) {
            matchedPlainIdx = ai;
            break;
          }
        }
        if (matchedPlainIdx !== -1) {
          if (rawSrcRef && mirror[matchedPlainIdx] && typeof mirror[matchedPlainIdx].seq === 'number') {
            seqBySourceRef.set(rawSrcRef, mirror[matchedPlainIdx].seq);
          }
          continue;
        }
      }
    }

    if (msg.role === 'user') {
      var userOrdinal = seenCleanUsers;
      seenCleanUsers += 1;
      if (msgSeq > 0 && Object.prototype.hasOwnProperty.call(seqIndexBySeq, msgSeq) && mirror[seqIndexBySeq[msgSeq]] && mirror[seqIndexBySeq[msgSeq]].role === 'user') {
        continue;
      }
      var incomingUserText = typeof msg.content === 'string' ? msg.content : '';
      // Match positional un-seq'd wire user prompt (including alternation-merged notices) without duplicating across sync calls
      if (!isCompactedView && userOrdinal < mirrorUsers.length) {
        var posUser = mirrorUsers[userOrdinal].msg;
        var posText = (posUser && typeof posUser.content === 'string') ? posUser.content : '';
        var sameOrMergedPos = Boolean(
          posText === incomingUserText ||
          (posText && incomingUserText.indexOf(posText + '\n\n') === 0)
        );
        if (sameOrMergedPos) {
          if (rawSrcRef && posUser && typeof posUser.seq === 'number') {
            seqBySourceRef.set(rawSrcRef, posUser.seq);
          }
          continue;
        }
      }
      if (!isCompactedView && ri < mirror.length && mirror[ri] && mirror[ri].role === 'user' && mirror[ri].content === msg.content) {
        continue;
      }
      if (isCompactedView) {
        var matchedExistingUser = null;
        for (var ui = mirror.length - 1; ui >= 0; ui--) {
          var mu = mirror[ui];
          if (!mu || mu.role !== 'user' || mu.kind === 'notice' || mu.kind === 'checkpoint') continue;
          var muText = typeof mu.content === 'string' ? mu.content : '';
          if (muText === incomingUserText || (muText && incomingUserText.indexOf(muText + '\n\n') === 0)) {
            matchedExistingUser = mu;
            break;
          }
        }
        if (matchedExistingUser) {
          if (rawSrcRef && typeof matchedExistingUser.seq === 'number') {
            seqBySourceRef.set(rawSrcRef, matchedExistingUser.seq);
          }
          continue;
        }
      }
    }

    if (!sessionCtx._hostSeqState || typeof sessionCtx._hostSeqState !== 'object') {
      sessionCtx._hostSeqState = { _nextSeq: 1 };
    }
    var clonedEntry = cloneMessageSafely(msg);
    var stampedPair = acs.assignHostMessageSeqAndKind([clonedEntry], sessionCtx._hostSeqState);
    clonedEntry = stampedPair[0];
    var pushedIdx = mirror.length;
    mirror.push(clonedEntry);
    if (clonedEntry.role === 'user' && clonedEntry.kind !== 'notice' && clonedEntry.kind !== 'checkpoint' && !clonedEntry.isSystemFeedback) {
      mirrorUsers.push({ idx: pushedIdx, msg: clonedEntry });
      lastMirrorUserIdx = pushedIdx;
    }
    if (rawSrcRef && typeof clonedEntry.seq === 'number' && clonedEntry.seq > 0) {
      seqBySourceRef.set(rawSrcRef, clonedEntry.seq);
    }
    if (typeof clonedEntry.seq === 'number' && Number.isFinite(clonedEntry.seq) && clonedEntry.seq > 0) {
      seqIndexBySeq[clonedEntry.seq] = pushedIdx;
    }
    if (clonedEntry.role === 'tool' && clonedEntry.tool_call_id) {
      toolIndexById[clonedEntry.tool_call_id] = pushedIdx;
    } else if (clonedEntry.role === 'assistant' && Array.isArray(clonedEntry.tool_calls)) {
      for (var pi = 0; pi < clonedEntry.tool_calls.length; pi++) {
        if (clonedEntry.tool_calls[pi] && clonedEntry.tool_calls[pi].id) {
          asstIndexByCallId[clonedEntry.tool_calls[pi].id] = pushedIdx;
        }
      }
    }
    if (clonedEntry.role === 'tool' && clonedEntry.result && (clonedEntry.tool_name === 'subagent_response' ||
        (clonedEntry.tool_name === 'wait_for_subagent' && clonedEntry.result.subagentSessionId))) {
      var srSubId = clonedEntry.result.subagent_id || clonedEntry.result.agentId || clonedEntry.result.id || '';
      if (srSubId) {
        shu.markSubagentLaunchMessageSettled(mirror, srSubId, {
          subagentSessionId: clonedEntry.result.subagentSessionId || clonedEntry.result.args?.subagentSessionId,
          status: clonedEntry.result.status,
          output: clonedEntry.result.output,
          success: clonedEntry.result.status === 'completed'
        });
      }
    }
  }

  return mirror.slice();
}
