// ==========================================
// IMMUTABLE UI HISTORY MIRROR SERVICE
// ==========================================

import * as shu from '../../agents/subagents/subagentHistoryUpdater.js';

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
  return cloned;
}

// Merge updated tool message without overwriting full un-trimmed output or pending->done transitions
function mergePreservedToolMessage(existingMsg, incomingMsg) {
  var next = cloneMessageSafely(incomingMsg);
  var incomingTrimmed = typeof next.content === 'string' && next.content.indexOf('[... Tool output trimmed pre-flight') !== -1;
  var existingPending = Boolean(existingMsg.result && (existingMsg.result.status === 'pending' || existingMsg.result.status === 'running'));

  // Never let LLM pre-flight trimming shorten an already captured full tool output in persisted UI state
  if (incomingTrimmed && typeof existingMsg.content === 'string' && existingMsg.content.length > 0) {
    next.content = existingMsg.content;
  }
  if (!existingPending && existingMsg.result && !next.result) {
    next.result = Object.assign({}, existingMsg.result);
  }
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
  var isCompactedView = Boolean(sessionCtx.contextCompacted || sessionCtx.contextEvicted);
  for (var ri = 0; ri < cleanMessages.length; ri++) {
    var msg = cleanMessages[ri];
    if (!msg) continue;

    if (msg.role === 'tool' && msg.tool_call_id && Object.prototype.hasOwnProperty.call(toolIndexById, msg.tool_call_id)) {
      var existToolIdx = toolIndexById[msg.tool_call_id];
      mirror[existToolIdx] = mergePreservedToolMessage(mirror[existToolIdx], msg);
      continue;
    }

    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      var firstId = msg.tool_calls[0] && msg.tool_calls[0].id;
      if (firstId && Object.prototype.hasOwnProperty.call(asstIndexByCallId, firstId)) {
        var existAsstIdx = asstIndexByCallId[firstId];
        var updatedAsst = cloneMessageSafely(msg);
        if (!updatedAsst.thinking && mirror[existAsstIdx].thinking) updatedAsst.thinking = mirror[existAsstIdx].thinking;
        if (!updatedAsst.content && mirror[existAsstIdx].content) updatedAsst.content = mirror[existAsstIdx].content;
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

    var clonedEntry = cloneMessageSafely(msg);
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
