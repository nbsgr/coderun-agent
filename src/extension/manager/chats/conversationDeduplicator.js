// ==========================================
// LOSSLESS CONVERSATION TOOL-OUTPUT DEDUPLICATOR
// ==========================================
// Strips byte-for-byte duplicate string aliases on tool messages without touching prompts,
// thinking tokens, assistant tool_calls/args, images, diffs, permissions, or non-equal messages.

// Strip trailing "\nMessage: <text>" only when exact same <text> already appears under "Content:"
function stripTrailingDuplicateMessageInDefaultFormat(formattedContent, dupSource) {
  if (typeof formattedContent !== 'string' || typeof dupSource !== 'string' || !dupSource) {
    return formattedContent;
  }
  if (!formattedContent.startsWith('Tool: ')) {
    return formattedContent;
  }
  var contentMarker = 'Content:' + dupSource;
  var contentIdx = formattedContent.indexOf(contentMarker);
  if (contentIdx === -1) {
    return formattedContent;
  }
  var searchFrom = contentIdx + contentMarker.length;
  var dupMsgSuffix = '\nMessage: ' + dupSource;
  var msgIdx = formattedContent.indexOf(dupMsgSuffix, searchFrom);
  if (msgIdx === -1) {
    return formattedContent;
  }
  var afterMsgIdx = msgIdx + dupMsgSuffix.length;
  if (afterMsgIdx === formattedContent.length || formattedContent.charAt(afterMsgIdx) === '\n') {
    return formattedContent.slice(0, msgIdx) + formattedContent.slice(afterMsgIdx);
  }
  return formattedContent;
}

// Resolve canonical string payload inside result object without guessing across unequal aliases
function pickCanonicalResultText(res) {
  if (!res || typeof res !== 'object') return null;
  if (typeof res.content === 'string') return res.content;
  if (typeof res.output === 'string') return res.output;
  return null;
}

// Deduplicate strictly identical aliases inside a single tool message without data loss
export function deduplicateToolMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'tool') {
    return msg;
  }

  var nextMsg = Object.assign({}, msg);
  var origRes = (msg.result && typeof msg.result === 'object') ? msg.result : null;
  var canonicalText = null;

  if (origRes) {
    var nextRes = Object.assign({}, origRes);
    canonicalText = pickCanonicalResultText(nextRes);

    if (canonicalText !== null) {
      if (typeof nextRes.result === 'string' && nextRes.result === canonicalText) {
        delete nextRes.result;
      }
      if (typeof nextRes.message === 'string' && nextRes.message === canonicalText) {
        delete nextRes.message;
      }
      if (typeof nextRes.summary === 'string' && typeof nextRes.output === 'string' && nextRes.summary === nextRes.output) {
        delete nextRes.summary;
      }
    } else if (typeof nextRes.message === 'string' && typeof nextRes.result === 'string' && nextRes.result === nextRes.message) {
      // Promote identical pair onto canonical content once rather than storing both aliases
      nextRes.content = nextRes.message;
      delete nextRes.message;
      delete nextRes.result;
      canonicalText = nextRes.content;
    }

    nextMsg.result = nextRes;
  }

  var outerDupAnchor = canonicalText || (origRes && typeof origRes.message === 'string' ? origRes.message : null);
  if (typeof nextMsg.content === 'string' && outerDupAnchor) {
    nextMsg.content = stripTrailingDuplicateMessageInDefaultFormat(nextMsg.content, outerDupAnchor);
  }

  return nextMsg;
}

// Upgrade a single conversation record in memory cleanly by deduplicating tool messages
export function deduplicateConversationRecord(conv, targetVersion) {
  if (!conv || typeof conv !== 'object') return conv;
  var nextConv = Object.assign({}, conv);
  if (Array.isArray(conv.messages)) {
    var outMsgs = [];
    for (var i = 0; i < conv.messages.length; i++) {
      outMsgs.push(deduplicateToolMessage(conv.messages[i]));
    }
    nextConv.messages = outMsgs;
  }
  if (typeof targetVersion === 'number' && targetVersion > 0) {
    nextConv.schemaVersion = targetVersion;
  }
  return nextConv;
}
