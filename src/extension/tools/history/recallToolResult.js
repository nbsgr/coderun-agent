// ==========================================
// RECALL FULL STORED TOOL RESULT TOOL
// ==========================================

import * as lcs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';

var RECALL_CALL_CHAR_CAP = 4000;

// Locate target stored tool message preferring seq, falling back to latest tool_call_id match (S6)
function findStoredToolMessage(messages, targetSeq, targetCallId) {
  var list = Array.isArray(messages) ? messages : [];
  var seqNum = (typeof targetSeq === 'number' && Number.isFinite(targetSeq)) ? Math.floor(targetSeq) : 0;

  if (seqNum > 0) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m && m.role === 'tool' && m.seq === seqNum) {
        return { message: m, ambiguous: false, matchCount: 1 };
      }
    }
  }

  if (targetCallId) {
    var cid = String(targetCallId);
    var matches = [];
    for (var j = 0; j < list.length; j++) {
      var mj = list[j];
      if (mj && mj.role === 'tool' && mj.tool_call_id === cid) {
        matches.push(mj);
      }
    }
    if (matches.length > 0) {
      return {
        message: matches[matches.length - 1],
        ambiguous: matches.length > 1,
        matchCount: matches.length
      };
    }
  }

  return { message: null, ambiguous: false, matchCount: 0 };
}

function findLegacyStoredMessages(context) {
  var allConvs = JSON.parse(lcs.loadStoredConversations(context.extensionContext) || '[]');
  for (var ci = 0; ci < allConvs.length; ci++) {
    if (allConvs[ci] && allConvs[ci].id === context.conversationId && Array.isArray(allConvs[ci].messages)) {
      return allConvs[ci].messages;
    }
  }
  return [];
}

// Retrieve a slice of the original stored tool output from immutable conversation history (A6, R8, S6)
export async function* recallToolResultTool(args, context) {
  var a = args || {};
  var targetSeq = a.seq !== undefined ? Number(a.seq) : undefined;
  var targetCallId = a.tool_call_id ? String(a.tool_call_id) : '';
  var resolvedCallId = (targetCallId && context && typeof context.resolveOrigToolCallId === 'function')
    ? context.resolveOrigToolCallId(targetCallId)
    : targetCallId;
  var startChar = Math.max(0, Math.floor(Number(a.startChar) || 0));
  var requestedEnd = a.endChar !== undefined ? Math.floor(Number(a.endChar)) : (startChar + RECALL_CALL_CHAR_CAP);
  var endChar = Math.min(startChar + RECALL_CALL_CHAR_CAP, Math.max(startChar, requestedEnd));

  var historyList = (context && typeof context.getHistoryMessages === 'function')
    ? context.getHistoryMessages()
    : [];

  var found = findStoredToolMessage(historyList, targetSeq, resolvedCallId);
  if (!found.message && resolvedCallId !== targetCallId) {
    found = findStoredToolMessage(historyList, targetSeq, targetCallId);
  }

  // Fallback to offloaded jsonl_v1/.idx.json disk seek first, then legacy globalState
  if (!found.message && context && context.extensionContext && context.conversationId) {
    try {
      var offloadedLookup = await csa.loadSingleOffloadedMessageBySeqOrCallId(
        context.extensionContext,
        context.conversationId,
        targetSeq,
        resolvedCallId
      );
      if (offloadedLookup && offloadedLookup.message) {
        found = offloadedLookup;
      }
    } catch (offloadReadErr) {
      console.debug('[TOOLS] recall_tool_result offloaded lookup skipped:', offloadReadErr ? offloadReadErr.message : offloadReadErr);
    }
    if (!found.message) {
      try {
        var diskFound = findStoredToolMessage(findLegacyStoredMessages(context), targetSeq, targetCallId);
        if (diskFound && diskFound.message) {
          found = diskFound;
        }
      } catch (readErr) {
        console.debug('[TOOLS] recall_tool_result storage lookup skipped:', readErr ? readErr.message : readErr);
      }
    }
  }
  if (!found.message) {
    yield {
      type: 'tool_result',
      tool: 'recall_tool_result',
      success: false,
      outcomeStatus: 'failed',
      message: 'No stored tool output found for seq=' + (targetSeq || 'unset') + ' tool_call_id=' + (targetCallId || 'unset') + '.'
    };
    return;
  }

  var fullText = typeof found.message.content === 'string'
    ? found.message.content
    : JSON.stringify(found.message.result || found.message.content || '');
  var totalChars = fullText.length;
  var clampedEnd = Math.min(totalChars, endChar);
  var slice = fullText.slice(startChar, clampedEnd);

  var headerParts = [
    '[Recalled stored output as it was when the tool ran — seq=' + (found.message.seq || targetSeq || '?') +
    ', tool=' + (found.message.tool_name || 'tool') +
    ', chars ' + startChar + '..' + clampedEnd + ' of ' + totalChars + ']'
  ];
  if (found.ambiguous) {
    headerParts.push('[Notice: ' + found.matchCount + ' entries shared tool_call_id="' + targetCallId + '"; returned latest match. Pass seq=' + (found.message.seq || '') + ' for exact lookup.]');
  }
  if (clampedEnd < totalChars) {
    headerParts.push('[More output remaining: call recall_tool_result(seq=' + (found.message.seq || targetSeq || '') + ', startChar=' + clampedEnd + ', endChar=' + Math.min(totalChars, clampedEnd + RECALL_CALL_CHAR_CAP) + ')]');
  }

  var payloadText = headerParts.join('\n') + '\n' + slice;
  yield {
    type: 'tool_result',
    tool: 'recall_tool_result',
    success: true,
    outcomeStatus: 'succeeded',
    recalledSeq: found.message.seq,
    recalledToolName: found.message.tool_name || '',
    totalChars: totalChars,
    content: payloadText,
    message: payloadText
  };
}
