// contextBudgetGuard.js
// Guards context limits via turn-boundary compaction, oversized tool trimming, and paired group eviction.
// Pure functions, traditional function declarations only.

import { sanitizeMessageSequence } from '../../agents/prompt/promptBuilder.js';
import { buildCompactCheckpoint, shouldAutoCompact } from '../../context/session/compactionManager.js';
import * as te from './tokenEstimator.js';

// ==========================================
// PRE-FLIGHT CONTEXT COMPACTION & TRIMMING
// ==========================================

function trimOversizedMessageContent(msg, limitTokens) {
  if (!msg || typeof msg.content !== 'string' || msg.content.length <= 4000) {
    return false;
  }
  var origLen = msg.content.length;
  var preview = msg.content.slice(0, 1600);
  msg.content = preview + '\n\n[... Tool output trimmed pre-flight (' + origLen.toLocaleString() + ' chars) to stay within model context window (' + limitTokens.toLocaleString() + ' tokens) ...]';
  return true;
}

export function tryAutoCompactInLoop(messages, activeToolDefinitions, limitTokens, sendEvent, sessionCtx, sessionId) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var preEst = te.estimatePromptTokens(list, activeToolDefinitions);
  var prevCp = (sessionCtx && sessionCtx.compactCheckpoint) || null;
  var overTokenThreshold = preEst >= Math.floor(effectiveLimit * 0.78);
  var overTurnThreshold = shouldAutoCompact(list, prevCp);

  if ((!overTokenThreshold && !overTurnThreshold) || list.length < 4) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var keepTurns = overTokenThreshold ? 1 : 2;
  var seenUsers = 0;
  var splitEnd = -1;
  for (var i = list.length - 1; i >= 1; i--) {
    var msg = list[i];
    if (msg && msg.role === 'user') {
      if (msg.isSystemFeedback || msg.source === 'runtime_feedback' || msg._isCompactedCheckpoint) continue;
      var uRaw = typeof msg.content === 'string' ? msg.content : '';
      if (uRaw.startsWith('## COMPACTED CONTEXT CHECKPOINT') || uRaw.startsWith('[SYSTEM RUNTIME NOTICE:')) continue;
      seenUsers++;
      if (seenUsers >= keepTurns) {
        splitEnd = i;
        break;
      }
    }
  }

  if (splitEnd <= 2 && overTokenThreshold) {
    var asstCount = 0;
    for (var ai = list.length - 1; ai >= 2; ai--) {
      if (list[ai] && list[ai].role === 'assistant') {
        asstCount++;
        if (asstCount >= 2) {
          splitEnd = ai;
          break;
        }
      }
    }
  }
  if (splitEnd <= 1) {
    splitEnd = Math.max(2, list.length - 4);
  }

  while (splitEnd > 1 && list[splitEnd] && list[splitEnd].role === 'tool') {
    splitEnd--;
  }
  if (splitEnd <= 2) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var hasExistingCpMsg = Boolean(list[1] && list[1].role === 'user' && (list[1]._isCompactedCheckpoint || (typeof list[1].content === 'string' && list[1].content.startsWith('## COMPACTED CONTEXT CHECKPOINT'))));
  var sliceStart = (prevCp && hasExistingCpMsg) ? 2 : 1;
  var sliceToCompact = list.slice(sliceStart, splitEnd);
  if (sliceToCompact.length < 2) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var nextNum = 1;
  if (prevCp && prevCp.id) {
    var parsedNum = parseInt(String(prevCp.id).replace('cp', ''), 10);
    if (!isNaN(parsedNum) && parsedNum > 0) nextNum = parsedNum + 1;
  }

  var cpArg = prevCp ? Object.assign({}, prevCp, { _incrementalSlice: true }) : null;
  var checkpoint = buildCompactCheckpoint(sliceToCompact, nextNum, cpArg);
  if (!checkpoint || !checkpoint.content) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  var tailMessages = list.slice(splitEnd);
  var rebuilt = [list[0]];
  if (tailMessages.length > 0 && tailMessages[0] && tailMessages[0].role === 'user' && !String(tailMessages[0].content || '').startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
    var origTailUserContent = typeof tailMessages[0]._originalUserContent === 'string'
      ? tailMessages[0]._originalUserContent
      : String(tailMessages[0].content || '');
    var mergedUser = Object.assign({}, tailMessages[0], {
      content: checkpoint.content + '\n\n' + origTailUserContent,
      _hasCompactedCheckpointPrefix: true,
      _originalUserContent: origTailUserContent
    });
    rebuilt.push(mergedUser);
    rebuilt = rebuilt.concat(tailMessages.slice(1));
  } else {
    rebuilt.push({ role: 'user', content: checkpoint.content, _isCompactedCheckpoint: true });
    rebuilt = rebuilt.concat(tailMessages);
  }
  var cleanRebuilt = sanitizeMessageSequence(rebuilt);
  var postCompactEst = te.estimatePromptTokens(cleanRebuilt, activeToolDefinitions);
  if (prevCp && postCompactEst >= preEst && !overTurnThreshold) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }
  list.length = 0;
  for (var r = 0; r < cleanRebuilt.length; r++) {
    list.push(cleanRebuilt[r]);
  }

  var keptTailCount = tailMessages.length;
  if (sessionCtx) {
    sessionCtx.compactCheckpoint = checkpoint;
    sessionCtx.contextCompacted = true;
  }
  if (typeof sendEvent === 'function') {
    sendEvent({
      type: 'compactCheckpoint',
      conversationId: sessionId || '',
      checkpoint: checkpoint,
      keptTailCount: keptTailCount,
      estimatedTokens: postCompactEst,
      auto: true
    });
  }

  return {
    compacted: true,
    checkpoint: checkpoint,
    keptTailCount: keptTailCount,
    estimatedTokens: postCompactEst
  };
}

export function evictOldestTurnOrToolGroup(list, startIndex) {
  if (!Array.isArray(list) || startIndex < 1 || startIndex >= list.length) {
    return 0;
  }
  for (var idx = startIndex; idx < list.length; idx++) {
    var item = list[idx];
    if (item && item.role === 'user') {
      var laterUsers = 0;
      for (var k = idx + 1; k < list.length; k++) {
        if (list[k] && list[k].role === 'user') laterUsers++;
      }
      if (laterUsers === 0) {
        continue;
      }
    }
    var endIndex = idx + 1;
    if (item && item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
      while (endIndex < list.length && list[endIndex] && list[endIndex].role === 'tool') {
        endIndex++;
      }
    } else if (item && item.role === 'tool') {
      while (endIndex < list.length && list[endIndex] && list[endIndex].role === 'tool') {
        endIndex++;
      }
    }
    if (endIndex >= list.length && list.length - (endIndex - idx) <= 1) {
      return 0;
    }
    var removedCount = endIndex - idx;
    list.splice(idx, removedCount);
    return removedCount;
  }
  return 0;
}

export function autoTrimMessagesForContextLimit(messages, activeToolDefinitions, limitTokens) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var threshold = Math.floor(effectiveLimit * 0.85);
  var estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  var truncatedCount = 0;

  if (list.length === 0 || estimate < threshold) {
    return { trimmed: false, estimatedTokens: estimate, truncatedCount: 0 };
  }

  var recentBoundary = Math.max(1, list.length - 2);
  for (var i = 0; i < recentBoundary && estimate >= threshold; i++) {
    if (list[i] && list[i].role === 'tool' && trimOversizedMessageContent(list[i], effectiveLimit)) {
      truncatedCount += 1;
      estimate = te.estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  for (var j = recentBoundary; j < list.length && estimate >= threshold; j++) {
    if (list[j] && list[j].role === 'tool' && trimOversizedMessageContent(list[j], effectiveLimit)) {
      truncatedCount += 1;
      estimate = te.estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  var removedMiddle = 0;
  var minTailKeep = 3;
  while (estimate >= threshold && list.length > minTailKeep) {
    var removedNow = evictOldestTurnOrToolGroup(list, 1);
    if (!removedNow) break;
    removedMiddle += removedNow;
    truncatedCount += removedNow;
    estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  }
  if (removedMiddle > 0) {
    var cleaned = sanitizeMessageSequence(list);
    list.length = 0;
    for (var ci = 0; ci < cleaned.length; ci++) {
      list.push(cleaned[ci]);
    }
    if (list.length > 1) {
      list.splice(1, 0, {
        role: 'system',
        _isPreFlightNotice: true,
        content: '[Pre-flight Context Guard: Dropped ' + removedMiddle + ' older history message(s) to keep request under ' + effectiveLimit.toLocaleString() + ' token limit.]'
      });
    }
    estimate = te.estimatePromptTokens(list, activeToolDefinitions);
  }

  return {
    trimmed: truncatedCount > 0,
    evicted: removedMiddle > 0,
    estimatedTokens: estimate,
    truncatedCount: truncatedCount
  };
}
