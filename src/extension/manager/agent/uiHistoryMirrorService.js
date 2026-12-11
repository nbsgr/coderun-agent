// ==========================================
// IMMUTABLE UI HISTORY MIRROR SERVICE
// ==========================================

import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';
import * as acs from '../chats/assignConversationSeq.js';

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
  if (!msg || typeof msg !== 'object') return false;
  if (msg._isHistoricalCompactedStub) return true;
  var text = typeof msg.content === 'string' ? msg.content.trim() : '';
  if (!text) return false;
  if (text.indexOf('[... Tool output trimmed pre-flight') !== -1) return true;
  if (/^(?:✅|❌)\s+.+\s+(?:successfully|failed)\.?$/i.test(text)) return true;
  return false;
}

// Seed immutableUiMessages from raw untouched history before buildMessages compacts LLM prompt messages
export function seedImmutableUiHistory(sessionCtx, rawHistory) {
  if (!sessionCtx || !Array.isArray(rawHistory) || rawHistory.length === 0) return [];
  var seeded = [];
  for (var i = 0; i < rawHistory.length; i++) {
    var rawMsg = rawHistory[i];
    if (!rawMsg || rawMsg.role === 'system' || rawMsg._isPreFlightNotice) continue;
    if (rawMsg.kind === 'notice' || rawMsg.isSystemFeedback || rawMsg.source === 'runtime_feedback') continue;
    var rawText = typeof rawMsg.content === 'string' ? rawMsg.content : '';
    if (rawText.startsWith('[SYSTEM RUNTIME NOTICE:')) continue;
    if (rawMsg.kind === 'checkpoint' || rawMsg._isCompactedCheckpoint || rawText.startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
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
  }
  if (existingMsg.kind) {
    next.kind = existingMsg.kind;
  }
  delete next._isHistoricalCompactedStub;
  return next;
}

// Reconcile runtime messages into an immutable append/upsert mirror protected from LLM context eviction
export function syncImmutableUiHistory(sessionCtx, cleanMessages) {
  if (!sessionCtx || !Array.isArray(cleanMessages)) {
    return Array.isArray(cleanMessages) ? cleanMessages : [];
  }
  if (!Array.isArray(sessionCtx.immutableUiMessages)) {
    sessionCtx.immutableUiMessages = [];
  }
  var mirror = sessionCtx.immutableUiMessages;

  // Build quick lookup maps for tool messages and assistant tool_call groups already persisted
  var toolIndexById = {};
  var asstIndexByCallId = {};
  for (var mi = 0; mi < mirror.length; mi++) {
    var mItem = mirror[mi];
    if (!mItem) continue;
    if (mItem.role === 'tool' && mItem.tool_call_id) {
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

  // Upsert clean messages into mirror in order so evicted turns stay intact
  var isCompactedView = Boolean(sessionCtx.contextCompacted || sessionCtx.contextEvicted || sessionCtx._isTailHydratedHistory);
  var wireToOrig = (sessionCtx._wireIdToOrigId && typeof sessionCtx._wireIdToOrigId === 'object') ? sessionCtx._wireIdToOrigId : {};
  for (var ri = 0; ri < cleanMessages.length; ri++) {
    var msg = cleanMessages[ri];
    if (!msg) continue;

    if (msg.role === 'tool') {
      var matchedToolIdx = -1;
      var canonicalToolId = (msg.tool_call_id && wireToOrig[msg.tool_call_id]) ? wireToOrig[msg.tool_call_id] : msg.tool_call_id;
      if (canonicalToolId && Object.prototype.hasOwnProperty.call(toolIndexById, canonicalToolId)) {
        matchedToolIdx = toolIndexById[canonicalToolId];
      } else if (!isCompactedView && ri < mirror.length && mirror[ri] && mirror[ri].role === 'tool') {
        matchedToolIdx = ri;
      }
      if (matchedToolIdx !== -1) {
        mirror[matchedToolIdx] = mergePreservedToolMessage(mirror[matchedToolIdx], msg);
        continue;
      }
    }

    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      var rawFirstId = msg.tool_calls[0] && msg.tool_calls[0].id;
      var firstId = (rawFirstId && wireToOrig[rawFirstId]) ? wireToOrig[rawFirstId] : rawFirstId;
      if (firstId && Object.prototype.hasOwnProperty.call(asstIndexByCallId, firstId)) {
        var existAsstIdx = asstIndexByCallId[firstId];
        var updatedAsst = cloneMessageSafely(msg);
        if (wireToOrig && Array.isArray(updatedAsst.tool_calls) && Array.isArray(mirror[existAsstIdx].tool_calls)) {
          updatedAsst.tool_calls = mirror[existAsstIdx].tool_calls;
        }
        if (!updatedAsst.thinking && mirror[existAsstIdx].thinking) updatedAsst.thinking = mirror[existAsstIdx].thinking;
        if (!updatedAsst.reasoning_content && mirror[existAsstIdx].reasoning_content) updatedAsst.reasoning_content = mirror[existAsstIdx].reasoning_content;
        if (!updatedAsst.content && mirror[existAsstIdx].content) updatedAsst.content = mirror[existAsstIdx].content;
        if (typeof mirror[existAsstIdx].seq === 'number' && Number.isFinite(mirror[existAsstIdx].seq)) {
          updatedAsst.seq = mirror[existAsstIdx].seq;
        }
        updatedAsst.kind = mirror[existAsstIdx].kind || 'assistant';
        mirror[existAsstIdx] = updatedAsst;
        continue;
      }
    }

    // Avoid duplicating prior user turns or final plain assistant messages when syncing non-evicted full arrays
    if (!isCompactedView && ri < mirror.length && mirror[ri] && mirror[ri].role === msg.role) {
      if (msg.role === 'user' && mirror[ri].content === msg.content) {
        continue;
      }
      if (msg.role === 'assistant' && !Array.isArray(msg.tool_calls) && !Array.isArray(mirror[ri].tool_calls) && mirror[ri].content === msg.content) {
        continue;
      }
    }

    // Skip duplicating already-recorded latest matching user message after compaction
    if (isCompactedView && msg.role === 'user') {
      var matchedUser = false;
      for (var ui = mirror.length - 1; ui >= 0; ui--) {
        if (mirror[ui] && mirror[ui].role === 'user' && mirror[ui].content === msg.content) {
          matchedUser = true;
          break;
        }
      }
      if (matchedUser) continue;
    }

    if (!sessionCtx._hostSeqState || typeof sessionCtx._hostSeqState !== 'object') {
      sessionCtx._hostSeqState = { _nextSeq: 1 };
    }
    var clonedEntry = cloneMessageSafely(msg);
    var stampedPair = acs.assignHostMessageSeqAndKind([clonedEntry], sessionCtx._hostSeqState);
    clonedEntry = stampedPair[0];
    var pushedIdx = mirror.length;
    mirror.push(clonedEntry);
    if (clonedEntry.role === 'tool' && clonedEntry.tool_call_id) {
      toolIndexById[clonedEntry.tool_call_id] = pushedIdx;
    } else if (clonedEntry.role === 'assistant' && Array.isArray(clonedEntry.tool_calls)) {
      for (var pi = 0; pi < clonedEntry.tool_calls.length; pi++) {
        if (clonedEntry.tool_calls[pi] && clonedEntry.tool_calls[pi].id) {
          asstIndexByCallId[clonedEntry.tool_calls[pi].id] = pushedIdx;
        }
      }
    }
    if (clonedEntry.role === 'tool' && clonedEntry.tool_name === 'subagent_response' && clonedEntry.result) {
      var srSubId = clonedEntry.result.subagent_id || clonedEntry.result.agentId || clonedEntry.result.id || '';
      if (srSubId) {
        shu.markSubagentLaunchMessageSettled(mirror, srSubId, {
          status: clonedEntry.result.status,
          output: clonedEntry.result.output,
          success: clonedEntry.result.status === 'completed'
        });
      }
    }
  }

  return mirror.slice();
}
