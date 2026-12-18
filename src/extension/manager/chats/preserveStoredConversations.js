// ==========================================
// VS CODE GLOBAL STATE TOOL DATA PROTECTOR
// ==========================================

import * as ut from 'node:util';
import * as rb from './merge/rebaseSnapshot.js';
import * as vm from './merge/validateMessageMutation.js';
import * as wg from '../agent/wireCompactionMarkerGuard.js';
import * as mtr from './merge/mergePreservedToolResult.js';
import * as mcw from './merge/mergeConversationWindow.js';

function isCompactedToolText(text) {
  return wg.isCompactedWireText(text);
}

// Merge persisted result metadata (diffs, permissions, checkpoints, entries, media) safely
function mergeStoredResultFields(nextMsg, oldMsg) {
  var merged = mtr.mergePreservedToolResult(nextMsg, oldMsg, isCompactedToolText);
  if (merged !== undefined) {
    nextMsg.result = merged;
  }
}

// Preserve rich saved tool outputs and diffs in VS Code globalState against compacted overwrites
// Find index offset in oldMsgs when an incoming partial/windowed array starts mid-conversation
function findIncomingWindowStartOffset(oldMsgs, incomingMsgs) {
  if (!Array.isArray(oldMsgs) || !Array.isArray(incomingMsgs) || incomingMsgs.length === 0) {
    return 0;
  }
  if (incomingMsgs.length >= oldMsgs.length) {
    return 0;
  }
  var firstInc = incomingMsgs[0];
  if (!firstInc || typeof firstInc !== 'object') {
    return 0;
  }
  if (typeof firstInc.seq === 'number' && firstInc.seq > 0) {
    for (var si = 0; si < oldMsgs.length; si++) {
      if (oldMsgs[si] && oldMsgs[si].seq === firstInc.seq) {
        return si;
      }
    }
  }
  if (typeof firstInc.msgId === 'string' && firstInc.msgId) {
    for (var mi = 0; mi < oldMsgs.length; mi++) {
      if (oldMsgs[mi] && oldMsgs[mi].msgId === firstInc.msgId) {
        return mi;
      }
    }
  }
  return 0;
}

export function preserveStoredConversationToolData(existingRawOrList, incomingRawOrList) {
  var wasString = typeof incomingRawOrList === 'string';
  var incomingList = incomingRawOrList;
  var existingList = existingRawOrList;

  if (wasString) {
    try {
      incomingList = JSON.parse(incomingRawOrList || '[]');
    } catch (parseInErr) {
      console.warn('[CHAT STORAGE] Failed parsing incoming payload:', parseInErr ? parseInErr.message : parseInErr);
      return incomingRawOrList;
    }
  }
  if (typeof existingRawOrList === 'string') {
    try {
      existingList = JSON.parse(existingRawOrList || '[]');
    } catch (parseOldErr) {
      console.warn('[CHAT STORAGE] Failed parsing existing globalState:', parseOldErr ? parseOldErr.message : parseOldErr);
      existingList = [];
    }
  }
  if (!Array.isArray(incomingList)) return incomingRawOrList;
  if (!Array.isArray(existingList) || existingList.length === 0) {
    return wasString ? JSON.stringify(incomingList) : incomingList;
  }

  var existingById = Object.create(null);
  for (var ei = 0; ei < existingList.length; ei++) {
    var eConv = existingList[ei];
    if (eConv && eConv.id) {
      existingById[eConv.id] = eConv;
    }
  }

  var protectedList = [];
  for (var ci = 0; ci < incomingList.length; ci++) {
    var conv = incomingList[ci];
    if (!conv || typeof conv !== 'object' || !conv.id || !existingById[conv.id] || !Array.isArray(conv.messages)) {
      protectedList.push(conv);
      continue;
    }

    var oldConv = existingById[conv.id];
    var oldMsgs = Array.isArray(oldConv.messages) ? oldConv.messages : [];
    // Rewinds use the revision-checked delta path. An empty UI snapshot is not a deletion.
    if (oldConv.revision > (conv.revision || 0)) {
      protectedList.push(rb.rebaseSnapshot(oldConv, conv));
      continue;
    }
    if (conv.messages.length === 0 && oldMsgs.length > 0) {
      protectedList.push(Object.assign({}, oldConv, conv, { messages: oldMsgs.slice() }));
      continue;
    }

    var windowOffset = findIncomingWindowStartOffset(oldMsgs, conv.messages);
    if (windowOffset === 0 && conv.isWindowed === true && typeof conv.windowStartIndex === 'number' && conv.windowStartIndex > 0 && conv.windowStartIndex < oldMsgs.length) {
      windowOffset = Math.floor(conv.windowStartIndex);
    }

    var oldById = new Map();
    var oldToolById = {};
    for (var omi = 0; omi < oldMsgs.length; omi++) {
      var om = oldMsgs[omi];
      if (om?.msgId) oldById.set(om.msgId, om);
      if (om && om.role === 'tool' && om.tool_call_id) {
        oldToolById[om.tool_call_id] = om;
      }
    }

    var nextMessages = [];
    for (var mi = 0; mi < conv.messages.length; mi++) {
      var msg = conv.messages[mi];
      var alignedIdx = windowOffset + mi;
      if (!msg || typeof msg !== 'object') {
        nextMessages.push(msg);
        continue;
      }

      // Older webviews can omit host IDs. Anchor identical rows before migration creates new IDs.
      var aligned = oldMsgs[alignedIdx];
      if (!msg.msgId && aligned?.msgId && aligned.role === msg.role && (!msg.seq || msg.seq === aligned.seq)) {
        var sameTool = msg.role === 'tool' && msg.tool_call_id && msg.tool_call_id === aligned.tool_call_id;
        if (sameTool || (msg.role !== 'tool' && ut.isDeepStrictEqual(msg.content, aligned.content))) {
          msg = Object.assign({}, msg, { msgId: aligned.msgId, seq: aligned.seq });
        }
      }
      var original = oldById.get(msg.msgId);
      if (original && (original.role !== msg.role || vm.validateMessageMutation(original, msg))) {
        nextMessages.push(original);
        continue;
      }
      if (msg.role === 'assistant') {
        var oldAsst = original || (oldMsgs[alignedIdx]?.role === 'assistant' ? oldMsgs[alignedIdx] : null);
        if (!oldAsst && Array.isArray(msg.tool_calls) && msg.tool_calls[0] && msg.tool_calls[0].id) {
          for (var oa = 0; oa < oldMsgs.length; oa++) {
            var candOa = oldMsgs[oa];
            if (candOa && candOa.role === 'assistant' && Array.isArray(candOa.tool_calls)) {
              for (var ot = 0; ot < candOa.tool_calls.length; ot++) {
                if (candOa.tool_calls[ot] && candOa.tool_calls[ot].id === msg.tool_calls[0].id) {
                  oldAsst = candOa;
                  break;
                }
              }
            }
            if (oldAsst) break;
          }
        }
        if (oldAsst) {
          var nextAsst = wg.mergePreservedAssistantMessage(oldAsst, msg, null, false);
          nextMessages.push(original ? Object.assign({}, original, nextAsst) : nextAsst);
        } else {
          nextMessages.push(msg);
        }
        continue;
      }

      if (msg.role !== 'tool') {
        // Window refreshes may omit the version chain of an edited prompt.
        nextMessages.push(original ? Object.assign({}, original, msg) : msg);
        continue;
      }

      var oldTool = (msg.tool_call_id && oldToolById[msg.tool_call_id]) ||
        (oldMsgs[alignedIdx] && oldMsgs[alignedIdx].role === 'tool' ? oldMsgs[alignedIdx] : null);
      if (!oldTool) {
        nextMessages.push(msg);
        continue;
      }

      var nextMsg = Object.assign({}, msg);
      if (!nextMsg.tool_name && oldTool.tool_name) {
        nextMsg.tool_name = oldTool.tool_name;
      }
      if (!nextMsg.media && oldTool.media) {
        nextMsg.media = Object.assign({}, oldTool.media);
      }
      if (!nextMsg.mediaList && Array.isArray(oldTool.mediaList)) {
        nextMsg.mediaList = oldTool.mediaList.slice();
      }
      var oldRichContent = typeof oldTool.content === 'string' && oldTool.content.length > 0 && !isCompactedToolText(oldTool.content);
      if (oldRichContent && (nextMsg._isHistoricalCompactedStub || isCompactedToolText(nextMsg.content) || !nextMsg.content)) {
        nextMsg.content = oldTool.content;
      }
      delete nextMsg._isHistoricalCompactedStub;
      mergeStoredResultFields(nextMsg, oldTool);
      nextMessages.push(original ? Object.assign({}, original, nextMsg) : nextMsg);
    }

    // Preserve both unloaded prefix [0 .. windowOffset - 1] and unloaded trailing suffix messages
    var finalMessages = mcw.mergeConversationWindow(oldMsgs, conv, windowOffset, nextMessages);
    protectedList.push(Object.assign({}, conv, { messages: finalMessages }));
  }

  return wasString ? JSON.stringify(protectedList) : protectedList;
}
