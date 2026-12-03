// agentLoop.js — Core agent loop: Think → Plan → Act → Verify
// User Request → Prompt Builder → Provider → Model → Tool Calls? → Execute → Loop

import { MAX_ITERATIONS, EVENT_TYPES } from './constants.js';
import { buildMessages, sanitizeMessageSequence } from './promptBuilder.js';
import { buildCompactCheckpoint, shouldAutoCompact } from '../context/compactionManager.js';
import { createProvider } from '../providers/providerManager.js';
import { getDefinitions } from '../tools/toolDefinitions.js';
import { formatExecutionReport, executeSingleToolCall, robustParseToolArguments } from '../tools/toolExecutor.js';
import { requestPermission } from '../tools/permissions.js';
import * as terminalManager from '../tools/terminalManager.js';
import * as events from './events.js';
import * as agentState from './agentState.js';
import * as runtime from './runtime.js';
import * as reviewEngine from '../execution/reviewEngine.js';
import * as executionTrace from '../execution/executionTrace.js';
import * as memoryManager from '../context/memoryManager.js';
import * as planningManager from '../context/planningManager.js';
import * as diffManager from '../tools/diffManager.js';
import * as mediaManager from '../media/mediaManager.js';
import { extractModelModality } from '../providers/modelClassifier.js';
import { getConfiguredOutputTokenLimit } from '../providers/providerUtils.js';
import { createTokenManager, getContextUsage } from './tokenManager.js';
// Phase 1 engines — extracted from agentLoop
import * as contextEngine from './contextEngine.js';
import * as mediaRuntime from './mediaRuntime.js';
import * as delegationEngine from './delegationEngine.js';
import * as decisionEngine from './decisionEngine.js';
import * as appConfig from './config.js';
import {
  isReadOnlyTool,
  cleanToolArgs,
  normalizeToolOutput,
  checkLoopHygiene,
  checkToolFailureRepetition
} from './toolContextBuilder.js';


var DEBUG = false;
function dbg() {
  if (DEBUG) {
    console.log.apply(console, arguments);
  }
}

export async function resolveDiff(id, accepted, sessionId, workspace) {
  return await diffManager.resolveDiff(id, accepted, sessionId, workspace);
}

function noop() {}

function formatReviewIssueItem(iss) {
  return '- ' + iss;
}

function getEffectiveSessionUsage(sessionUsage, activeTrace) {
  var inT = (sessionUsage && sessionUsage.prompt_tokens) || 0;
  var outT = (sessionUsage && sessionUsage.completion_tokens) || 0;
  var totT = (sessionUsage && sessionUsage.total_tokens) || (inT + outT);
  var reqCount = (sessionUsage && sessionUsage.requests) || 0;
  if (totT === 0 && activeTrace && activeTrace.metrics && activeTrace.metrics.totalTokens) {
    inT = activeTrace.metrics.totalTokens.input || 0;
    outT = activeTrace.metrics.totalTokens.output || 0;
    totT = activeTrace.metrics.totalTokens.total || (inT + outT);
  }
  var res = {
    prompt_tokens: inT,
    completion_tokens: outT,
    total_tokens: totT,
    requests: reqCount,
    input: inT,
    output: outT,
    total: totT
  };
  if (sessionUsage && sessionUsage.reasoning_tokens) {
    res.reasoning_tokens = sessionUsage.reasoning_tokens;
  }
  return res;
}

function projectApiMessageForEstimate(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  var wireMsg = {};
  if (msg.role !== undefined) wireMsg.role = msg.role;
  if (msg.content !== undefined) {
    wireMsg.content = msg.content;
  } else if (msg.role === 'assistant') {
    wireMsg.content = null;
  }
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    wireMsg.tool_calls = msg.tool_calls;
  }
  if (msg.tool_call_id !== undefined) wireMsg.tool_call_id = msg.tool_call_id;
  if (msg.name !== undefined) wireMsg.name = msg.name;
  return wireMsg;
}

function estimatePromptTokens(messages, toolDefinitions) {
  var list = messages || [];
  var imageTokenEstimate = 0;
  var sanitizedMessages = [];
  for (var i = 0; i < list.length; i++) {
    var msg = list[i];
    if (!msg || typeof msg !== 'object') {
      sanitizedMessages.push(msg);
      continue;
    }
    var wireMsg = projectApiMessageForEstimate(msg);
    var hasImgs = (Array.isArray(msg.images) && msg.images.length > 0) || Boolean(msg.image);
    if (hasImgs) {
      var imgCount = Array.isArray(msg.images) ? msg.images.length : (msg.image ? 1 : 0);
      imageTokenEstimate += imgCount * 1500;
    }
    sanitizedMessages.push(wireMsg);
  }
  var msgsChars = JSON.stringify(sanitizedMessages).length;
  var toolsList = Array.isArray(toolDefinitions) ? toolDefinitions : [];
  var toolsChars = toolsList.length > 0 ? JSON.stringify(toolsList).length : 0;
  // Use 3.8 chars/token for repetitive JSON tool schemas and conservative 2.6 chars/token for wire messages.
  return Math.ceil(msgsChars / 2.6) + Math.ceil(toolsChars / 3.8) + imageTokenEstimate;
}

function calibratePromptEstimate(rawEstimate, lastActualPromptTokens, lastRawEstimate) {
  var raw = Number(rawEstimate) || 0;
  if (raw <= 0) return 0;
  var prevActual = Number(lastActualPromptTokens) || 0;
  var prevRaw = Number(lastRawEstimate) || 0;
  if (prevActual > 0 && prevRaw > 0) {
    var scale = Math.min(1.15, Math.max(0.5, prevActual / prevRaw));
    return Math.max(1, Math.round(raw * scale));
  }
  return raw;
}

function getOutputTokenReservation(config) {
  return getConfiguredOutputTokenLimit(config).limit;
}

function parseContextLimitErrorTokens(rawMsg) {
  var text = String(rawMsg || '');
  var result = { actualTokens: 0, limitTokens: 0 };
  if (!text) return result;

  var actualPatterns = [
    /your messages resulted in (\d[\d,]*) tokens/i,
    /input token count[^\d]*(\d[\d,]*)/i,
    /prompt contains (\d[\d,]*) tokens/i,
    /requested (\d[\d,]*) tokens/i
  ];
  for (var ai = 0; ai < actualPatterns.length; ai++) {
    var actualMatch = text.match(actualPatterns[ai]);
    if (actualMatch && actualMatch[1]) {
      result.actualTokens = parseInt(actualMatch[1].replace(/,/g, ''), 10) || 0;
      break;
    }
  }

  var limitPatterns = [
    /limit of (\d[\d,]*) tokens/i,
    /maximum context length is (\d[\d,]*) tokens/i,
    /max(?:imum)?(?: input)? tokens[^\d]*(\d[\d,]*)/i
  ];
  for (var li = 0; li < limitPatterns.length; li++) {
    var limitMatch = text.match(limitPatterns[li]);
    if (limitMatch && limitMatch[1]) {
      result.limitTokens = parseInt(limitMatch[1].replace(/,/g, ''), 10) || 0;
      break;
    }
  }

  return result;
}

function getExtensionModelInputLimit(modelName, config) {
  var configured = config && (config.contextLength || config.num_ctx || config.maxInputTokens);
  if (configured && Number(configured) > 0) {
    return Number(configured);
  }
  var lower = String(modelName || '').toLowerCase();
  if (!lower) return 131072;
  if (lower.indexOf('gpt-5') !== -1) return 272000;
  if (lower.indexOf('gpt-4.1') !== -1) return 1047576;
  if (lower.indexOf('o4-mini') !== -1 || lower.indexOf('o3') !== -1 || lower.indexOf('o1') !== -1) return 200000;
  if (lower.indexOf('gpt-4o') !== -1 || lower.indexOf('gpt-4-turbo') !== -1 || lower.indexOf('chatgpt-4o') !== -1) return 128000;
  if (lower.indexOf('claude-4') !== -1 || lower.indexOf('claude-3-7') !== -1 || lower.indexOf('claude-3.7') !== -1 ||
      lower.indexOf('claude-3-5') !== -1 || lower.indexOf('claude-3.5') !== -1 || lower.indexOf('claude-3') !== -1) {
    return 200000;
  }
  if (lower.indexOf('gemini-2.5') !== -1 || lower.indexOf('gemini-2.0') !== -1 || lower.indexOf('gemini-1.5') !== -1) {
    return 1000000;
  }
  if (lower.indexOf('deepseek') !== -1 || lower.indexOf('qwen3') !== -1 || lower.indexOf('qwen2.5') !== -1) {
    return 131072;
  }
  return 131072;
}

function trimOversizedMessageContent(msg, limitTokens) {
  if (!msg || typeof msg.content !== 'string' || msg.content.length <= 4000) {
    return false;
  }
  var origLen = msg.content.length;
  var preview = msg.content.slice(0, 1600);
  msg.content = preview + '\n\n[... Tool output trimmed pre-flight (' + origLen.toLocaleString() + ' chars) to stay within model context window (' + limitTokens.toLocaleString() + ' tokens) ...]';
  return true;
}

function tryAutoCompactInLoop(messages, activeToolDefinitions, limitTokens, sendEvent, sessionCtx, sessionId) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var preEst = estimatePromptTokens(list, activeToolDefinitions);
  var prevCp = (sessionCtx && sessionCtx.compactCheckpoint) || null;
  var overTokenThreshold = preEst >= Math.floor(effectiveLimit * 0.78);
  var overTurnThreshold = shouldAutoCompact(list, prevCp);

  if ((!overTokenThreshold && !overTurnThreshold) || list.length < 4) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }

  // Keep messages[0] (system) and preserve the most recent turn(s) cleanly without splitting tool_calls/tool pairs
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

  // On long single-turn loops hitting token limits, allow compacting completed earlier assistant+tool groups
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

  // Ensure splitEnd never lands directly on a tool result whose assistant(tool_calls) was before splitEnd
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
  var postCompactEst = estimatePromptTokens(cleanRebuilt, activeToolDefinitions);
  if (prevCp && postCompactEst >= preEst && !overTurnThreshold) {
    return { compacted: false, checkpoint: null, keptTailCount: 0, estimatedTokens: preEst };
  }
  list.length = 0;
  for (var r = 0; r < cleanRebuilt.length; r++) {
    list.push(cleanRebuilt[r]);
  }

  var keptTailCount = tailMessages.length;
  var postEst = postCompactEst;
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
      estimatedTokens: postEst,
      auto: true
    });
  }

  return {
    compacted: true,
    checkpoint: checkpoint,
    keptTailCount: keptTailCount,
    estimatedTokens: postEst
  };
}

function evictOldestTurnOrToolGroup(list, startIndex) {
  if (!Array.isArray(list) || startIndex < 1 || startIndex >= list.length) {
    return 0;
  }
  // Protect the sole remaining non-system user message from eviction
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

function autoTrimMessagesForContextLimit(messages, activeToolDefinitions, limitTokens) {
  var list = messages || [];
  var effectiveLimit = (typeof limitTokens === 'number' && limitTokens > 0) ? limitTokens : 131072;
  var threshold = Math.floor(effectiveLimit * 0.85);
  var estimate = estimatePromptTokens(list, activeToolDefinitions);
  var truncatedCount = 0;

  if (list.length === 0 || estimate < threshold) {
    return { trimmed: false, estimatedTokens: estimate, truncatedCount: 0 };
  }

  // Pass 1: Trim older oversized tool messages before touching recent turns
  var recentBoundary = Math.max(1, list.length - 2);
  for (var i = 0; i < recentBoundary && estimate >= threshold; i++) {
    if (list[i] && list[i].role === 'tool' && trimOversizedMessageContent(list[i], effectiveLimit)) {
      truncatedCount += 1;
      estimate = estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  // Pass 2: If still over 85% budget, also cap oversized latest tool payloads
  for (var j = recentBoundary; j < list.length && estimate >= threshold; j++) {
    if (list[j] && list[j].role === 'tool' && trimOversizedMessageContent(list[j], effectiveLimit)) {
      truncatedCount += 1;
      estimate = estimatePromptTokens(list, activeToolDefinitions);
    }
  }

  // Pass 3: Evict oldest complete turn/tool groups (preserving assistant tool_calls <-> tool pairing)
  var removedMiddle = 0;
  var minTailKeep = 3;
  while (estimate >= threshold && list.length > minTailKeep) {
    var removedNow = evictOldestTurnOrToolGroup(list, 1);
    if (!removedNow) break;
    removedMiddle += removedNow;
    truncatedCount += removedNow;
    estimate = estimatePromptTokens(list, activeToolDefinitions);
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
    estimate = estimatePromptTokens(list, activeToolDefinitions);
  }

  return {
    trimmed: truncatedCount > 0,
    evicted: removedMiddle > 0,
    estimatedTokens: estimate,
    truncatedCount: truncatedCount
  };
}

function hasPriorThinkingInTurn(msgList) {
  if (!msgList || !msgList.length) return false;
  for (var i = msgList.length - 1; i >= 0; i--) {
    var m = msgList[i];
    if (m && m.role === 'user') break;
    if (m && m.role === 'assistant' && (m.thinking || m.reasoning_content || m.thought || m.reasoning)) {
      return true;
    }
  }
  return false;
}

function formatAgentApiError(err, config, currentTokens, iteration) {
  if (!err) return 'Unknown error occurred while calling the model API.';

  var rawMsg = (err && err.message) ? String(err.message) : String(err || '');
  var causeMsg = (err && err.cause && err.cause.message) ? String(err.cause.message) : '';
  var errCode = (err && err.code) || (err && err.cause && err.cause.code) || '';
  var errStatus = (err && err.status) || (err && err.statusCode) || (err && err.response && err.response.status) || '';
  var errType = (err && err.type) || (err && err.error && err.error.type) || (err && err.name) || '';
  var errDetails = (err && err.error && (err.error.message || err.error.code)) || '';

  var modelName = (config && config.model) || 'Model';
  var parsedErrInfo = parseContextLimitErrorTokens(rawMsg || errDetails || '');
  var reportedTokens = parsedErrInfo.actualTokens > 0 ? parsedErrInfo.actualTokens : currentTokens;
  var tokenInfo = '';
  if (reportedTokens) {
    var formattedTok = typeof reportedTokens === 'number'
      ? (reportedTokens > 1000 ? Math.round(reportedTokens / 1000) + 'K' : reportedTokens)
      : reportedTokens;
    var limitSuffix = parsedErrInfo.limitTokens > 0
      ? (' / ' + (parsedErrInfo.limitTokens > 1000 ? Math.round(parsedErrInfo.limitTokens / 1000) + 'K limit' : parsedErrInfo.limitTokens + ' limit'))
      : '';
    tokenInfo = ' (~' + formattedTok + ' tokens in context' + limitSuffix + ')';
  }

  var isTerminated = rawMsg.toLowerCase().indexOf('terminated') !== -1 || 
                     causeMsg.toLowerCase().indexOf('terminated') !== -1 || 
                     String(errCode).indexOf('TERMINATED') !== -1 ||
                     String(errCode) === 'ECONNRESET';
  var isTimeout = rawMsg.toLowerCase().indexOf('timeout') !== -1 || 
                  rawMsg.toLowerCase().indexOf('timed out') !== -1 || 
                  String(errType).indexOf('Timeout') !== -1 || 
                  errCode === 'ETIMEDOUT';
  var isRateLimit = errStatus === 429 || rawMsg.toLowerCase().indexOf('rate limit') !== -1;
  var isContextExceeded = errStatus === 400 && (rawMsg.toLowerCase().indexOf('context') !== -1 || rawMsg.toLowerCase().indexOf('token') !== -1 || String(errDetails).toLowerCase().indexOf('context') !== -1);

  if (isTerminated) {
    return 'Connection to ' + modelName + ' terminated abruptly' + tokenInfo + '.\n\n' +
      '• Reason: The remote model server closed the network connection or socket prematurely before completing the response.\n' +
      '• Likely causes: The prompt context size' + tokenInfo + ' may have exceeded the model\'s context window limit or caused GPU memory exhaustion (OOM), or the server-side idle timeout dropped the connection.\n' +
      (errCode ? ('• Technical Code: ' + errCode + '\n') : '') +
      (errStatus ? ('• HTTP Status: ' + errStatus + '\n') : '') +
      (causeMsg && causeMsg !== 'terminated' ? ('• Underlying Cause: ' + causeMsg + '\n') : '') +
      '• Recommendation: Use the "Compact" button in the chat toolbar to compress conversation history and reduce token usage, or check your provider connection.';
  }

  if (isTimeout) {
    return 'Request to ' + modelName + ' timed out' + tokenInfo + '.\n\n' +
      '• Reason: The model took longer than the request timeout limit to respond.\n' +
      '• Recommendation: Click "Compact" to reduce context size, or increase the request timeout in Settings.';
  }

  if (isContextExceeded) {
    return 'Context length exceeded for ' + modelName + tokenInfo + '.\n\n' +
      '• Reason: The conversation history and tool outputs exceeded the model\'s maximum token window.\n' +
      (rawMsg ? ('• Details: ' + rawMsg + '\n') : '') +
      '• Recommendation: Click "Compact" to compress previous turns or start a new chat session.';
  }

  if (isRateLimit) {
    return 'API Rate Limit Exceeded (HTTP 429) for ' + modelName + '.\n\n' +
      '• Reason: The provider\'s request quota or rate limit has been reached.\n' +
      (rawMsg ? ('• Details: ' + rawMsg + '\n') : '') +
      '• Recommendation: Wait a moment before retrying or check your provider quota.';
  }

  var parts = [];
  if (errStatus) {
    parts.push('API Error (HTTP ' + errStatus + (errType ? ' - ' + errType : '') + ')');
  } else if (errType && errType !== 'Error') {
    parts.push(errType);
  } else {
    parts.push('API Call Failed for ' + modelName);
  }

  var msgText = errDetails || rawMsg;
  if (msgText) parts.push(msgText);
  if (errCode && errCode !== errStatus) parts.push('(Code: ' + errCode + ')');
  if (causeMsg && causeMsg !== rawMsg) parts.push('Cause: ' + causeMsg);

  return parts.join(': ');
}

function handleStopRequest(sessionId, sendEvent, fullContent, fullThinking) {
  var currentState = agentState.getState(sessionId);
  if (agentState.isTerminal(sessionId)) {
    return {
      content: fullContent,
      thinking: fullThinking,
      done: currentState === 'completed',
      stopped: false
    };
  }

  agentState.transitionWithTrace('stopped', sessionId, executionTrace);
  events.emit('state_changed', { state: 'stopped', sessionId: sessionId });
  var stoppedTrace = executionTrace.finishRun(sessionId, 'stopped');
  if (stoppedTrace) {
    sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: stoppedTrace });
  }
  sendEvent({
    type: EVENT_TYPES.AGENT_DONE,
    reason: 'stopped',
    content: fullContent,
    thinking: fullThinking
  });
  return { content: fullContent, thinking: fullThinking, done: false, stopped: true };
}

function emitAndForwardEvent(sendEventCallback, event) {
  events.emit('agent:' + (event.type || 'event'), event);
  sendEventCallback(event);
}

function extractCleanUiMessagesForSync(messages, sessionCtx) {
  var convMsgs = [];
  var isPartialContext = Boolean(sessionCtx && (sessionCtx.contextCompacted || sessionCtx.contextEvicted));
  for (var i = 0; i < messages.length; i++) {
    var rawMsg = messages[i];
    if (!rawMsg || rawMsg.role === 'system' || rawMsg._isPreFlightNotice) continue;
    if (rawMsg.isSystemFeedback || rawMsg.source === 'runtime_feedback') continue;
    var rawText = typeof rawMsg.content === 'string' ? rawMsg.content : '';
    if (rawText.startsWith('[SYSTEM RUNTIME NOTICE:')) continue;
    if (rawMsg._isCompactedCheckpoint || rawText.startsWith('## COMPACTED CONTEXT CHECKPOINT')) {
      if (rawMsg._hasCompactedCheckpointPrefix && typeof rawMsg._originalUserContent === 'string') {
        var restored = Object.assign({}, rawMsg, { content: rawMsg._originalUserContent });
        delete restored._hasCompactedCheckpointPrefix;
        delete restored._originalUserContent;
        delete restored._isCompactedCheckpoint;
        convMsgs.push(restored);
      } else {
        isPartialContext = true;
      }
      continue;
    }
    convMsgs.push(Object.assign({}, rawMsg));
  }
  if (isPartialContext && convMsgs.length > 0) {
    var lastRealUserIdx = -1;
    for (var u = convMsgs.length - 1; u >= 0; u--) {
      if (convMsgs[u] && convMsgs[u].role === 'user') {
        lastRealUserIdx = u;
        break;
      }
    }
    if (lastRealUserIdx !== -1) {
      // Send only active-turn messages after the last user prompt so saveConversationMessageBatch preserves all prior user history intact.
      convMsgs = convMsgs.slice(lastRealUserIdx + 1);
    } else if (convMsgs[0] && convMsgs[0].role === 'user') {
      convMsgs = convMsgs.slice(1);
    }
  }
  return convMsgs;
}

function forwardHistoryUpdate(messages, initialLength, sendEvent, sessionCtx, config) {
  try {
    var convMsgs = extractCleanUiMessagesForSync(messages, sessionCtx);
    for (var i = 0; i < convMsgs.length; i++) {
      var m = convMsgs[i];
      if (!m.model && config && config.model) m.model = config.model;
      if (!m.provider && config && config.provider) m.provider = config.provider;
    }
    if (convMsgs.length === 0) return;
    sendEvent({
      type: 'chat_history_update',
      messages: convMsgs,
      plan: sessionCtx && sessionCtx.plan
    });
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
}

function advancePlanChecklist(rawPlanStr, markAllComplete) {
  if (typeof rawPlanStr !== 'string' || !rawPlanStr.trim()) return null;
  var lines = rawPlanStr.split('\n');
  var updated = false;
  var foundIncomplete = false;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var m = line.match(/^([-*]\s*\[)([ \/xX!→>✓])(\]\s*(?:#?[0-9a-zA-Z_.-]+\s*:?|\b\d+[.)]\s*)?\s*.*)$/);
    if (m) {
      var prefix = m[1];
      var mark = m[2];
      var rest = m[3];
      var isDone = (mark === 'x' || mark === 'X' || mark === '✓');

      if (markAllComplete) {
        if (!isDone) {
          lines[i] = prefix + 'x' + rest;
          updated = true;
        }
      } else {
        if (!isDone) {
          if (!foundIncomplete) {
            lines[i] = prefix + 'x' + rest;
            updated = true;
            foundIncomplete = true;
          } else {
            if (mark === ' ') {
              lines[i] = prefix + '/' + rest;
            }
            break;
          }
        }
      }
    }
  }

  return updated ? lines.join('\n') : null;
}

function extractFallbackToolCalls(content, activeDefs, iteration) {
  if (!content || typeof content !== 'string') return null;
  var trimmed = content.trim();
  if (trimmed.indexOf('{') === -1) return null;

  var validNames = {};
  if (activeDefs && activeDefs.length) {
    for (var d = 0; d < activeDefs.length; d++) {
      var def = activeDefs[d];
      var name = (def.function && def.function.name) || def.name;
      if (name) validNames[name] = true;
    }
  }

  var targetStr = trimmed;
  var fenceMatch = targetStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) {
    targetStr = fenceMatch[1].trim();
  }

  var parsedObj = null;
  try {
    parsedObj = JSON.parse(targetStr);
  } catch (_) {
    var firstBrace = targetStr.indexOf('{');
    var lastBrace = targetStr.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsedObj = JSON.parse(targetStr.substring(firstBrace, lastBrace + 1));
      } catch (catchErr) { console.debug('[CODERUN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
    }
  }

  if (!parsedObj || typeof parsedObj !== 'object') return null;

  var extracted = [];
  if (Array.isArray(parsedObj.tool_calls) && parsedObj.tool_calls.length) {
    for (var i = 0; i < parsedObj.tool_calls.length; i++) {
      var tc = parsedObj.tool_calls[i];
      var tcName = (tc.function && tc.function.name) || tc.name;
      if (tcName && (!validNames || Object.keys(validNames).length === 0 || validNames[tcName])) {
        var tcArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
        extracted.push({
          id: tc.id || ('call_' + iteration + '_' + i),
          type: 'function',
          function: {
            name: tcName,
            arguments: typeof tcArgs === 'string' ? tcArgs : JSON.stringify(tcArgs)
          }
        });
      }
    }
  } else if (parsedObj.name && (parsedObj.arguments || parsedObj.parameters)) {
    var singleName = parsedObj.name;
    if (!validNames || Object.keys(validNames).length === 0 || validNames[singleName]) {
      var sArgs = parsedObj.arguments || parsedObj.parameters || {};
      extracted.push({
        id: parsedObj.id || ('call_' + iteration + '_0'),
        type: 'function',
        function: {
          name: singleName,
          arguments: typeof sArgs === 'string' ? sArgs : JSON.stringify(sArgs)
        }
      });
    }
  }

  if (extracted.length > 0) {
    return {
      toolCalls: extracted,
      cleanedContent: fenceMatch ? content.replace(fenceMatch[0], '').trim() : ''
    };
  }
  return null;
}

function syncPlanStringWithRuntime(newPlanStr, sessionId, markAllComplete) {
  try {
    var activePlan = runtime.getCurrentPlan(sessionId);
    if (activePlan) {
      activePlan.rawPlan = newPlanStr;
      var hasIncomplete = /[-*]\s*\[[ \/]\]/.test(newPlanStr);
      if (markAllComplete || !hasIncomplete) {
        activePlan.status = 'completed';
        try {
          planningManager.updatePlanStatus(activePlan.id, 'completed');
        } catch (catchErr) { console.debug('[CODERUN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      }
      runtime.updatePlan(activePlan);
    }
  } catch (catchErr) { console.debug('[CODERUN] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
}

function autoUpdatePlanOnToolSuccess(sessionCtx, sessionId, results, sendEvent) {
  if (!sessionCtx || !results || !results.length || typeof sendEvent !== 'function') return;

  var hadExplicitPlanTool = false;
  var hadRelevantSuccess = false;
  for (var i = 0; i < results.length; i++) {
    var tName = results[i].tool_name;
    if (tName === 'create_plan' || tName === 'update_plan') {
      hadExplicitPlanTool = true;
      break;
    }
    var res = results[i].result;
    if (res && res.success !== false) {
      if (tName === 'spawn_subagent' || tName === 'wait_for_subagent' || (tName === 'subagent_status' && res.progress === 'completed')) {
        hadRelevantSuccess = true;
      }
    }
  }

  if (hadExplicitPlanTool || !hadRelevantSuccess) return;

  var planSource = sessionCtx.plan;
  if (!planSource) {
    var rtPlan = runtime.getCurrentPlan(sessionId);
    if (rtPlan && rtPlan.rawPlan) {
      planSource = rtPlan.rawPlan;
    }
  }

  var rawStr = '';
  if (typeof planSource === 'string') {
    rawStr = planSource;
  } else if (planSource && typeof planSource.rawPlan === 'string') {
    rawStr = planSource.rawPlan;
  }

  if (!rawStr) return;

  var updatedStr = advancePlanChecklist(rawStr, false);
  if (updatedStr) {
    if (typeof sessionCtx.plan === 'string') {
      sessionCtx.plan = updatedStr;
    } else if (sessionCtx.plan && typeof sessionCtx.plan === 'object') {
      sessionCtx.plan.rawPlan = updatedStr;
    } else {
      sessionCtx.plan = updatedStr;
    }
    syncPlanStringWithRuntime(updatedStr, sessionId, false);
    sendEvent({ type: 'plan_updated', plan: updatedStr });
  }
}

function autoCompletePlanOnDone(sessionCtx, sessionId, sendEvent) {
  if (!sessionCtx || typeof sendEvent !== 'function') return;

  var planSource = sessionCtx.plan;
  if (!planSource) {
    var rtPlan = runtime.getCurrentPlan(sessionId);
    if (rtPlan && rtPlan.rawPlan) {
      planSource = rtPlan.rawPlan;
    }
  }

  var rawStr = '';
  if (typeof planSource === 'string') {
    rawStr = planSource;
  } else if (planSource && typeof planSource.rawPlan === 'string') {
    rawStr = planSource.rawPlan;
  }

  if (!rawStr) return;

  var updatedStr = advancePlanChecklist(rawStr, true);
  if (updatedStr) {
    if (typeof sessionCtx.plan === 'string') {
      sessionCtx.plan = updatedStr;
    } else if (sessionCtx.plan && typeof sessionCtx.plan === 'object') {
      sessionCtx.plan.rawPlan = updatedStr;
      sessionCtx.plan.status = 'completed';
    } else {
      sessionCtx.plan = updatedStr;
    }
    syncPlanStringWithRuntime(updatedStr, sessionId, true);
    sendEvent({ type: 'plan_updated', plan: updatedStr });
  }
}

function isVerificationToolOrCommand(toolName, args) {
  var name = String(toolName || '').toLowerCase();
  if (name === 'verify' || name === 'test' || name === 'run_tests') {
    return true;
  }
  if (name === 'run_command' || name === 'run_terminal_command' || name === 'run_terminal' || name === 'terminal') {
    var rawCmd = '';
    if (typeof args === 'string') {
      rawCmd = args;
    } else if (args && typeof args === 'object') {
      rawCmd = args.command || args.cmd || args.action || '';
    }
    var cmd = String(rawCmd).toLowerCase();
    if (cmd.indexOf('test') !== -1 ||
        cmd.indexOf('pytest') !== -1 ||
        cmd.indexOf('jest') !== -1 ||
        cmd.indexOf('vitest') !== -1 ||
        cmd.indexOf('mocha') !== -1 ||
        cmd.indexOf('check') !== -1 ||
        cmd.indexOf('cargo test') !== -1 ||
        cmd.indexOf('go test') !== -1) {
      return true;
    }
  }
  return false;
}

export async function runAgentLoop(userPrompt, config, options) {
  var rawWs = options.workspace || '';
  var workspace = typeof rawWs === 'string' ? rawWs : (rawWs && (rawWs.fsPath || rawWs.workspace || rawWs.path || '')) || '';
  var history = options.history || [];
  var sessionId = options.sessionId || (history.length > 0 ? String(history[0].session_id || '') : '') || ('session_' + Date.now());

  var isContinuation = options.isContinuation || !userPrompt || userPrompt === 'Continue';
  var effectivePrompt = userPrompt || '';
  if (!effectivePrompt && history && history.length) {
    for (var hi = history.length - 1; hi >= 0; hi--) {
      if (history[hi].role === 'user' && history[hi].content) {
        effectivePrompt = history[hi].content;
        break;
      }
    }
  }
  if (!effectivePrompt) {
    try {
      effectivePrompt = runtime.getGoal(sessionId) || 'Continue';
    } catch (_) {
      effectivePrompt = 'Continue';
    }
  }

  var agentIdentity = options.agentIdentity || {
    agentId: 'agent_root_' + sessionId,
    id: 'root',
    name: 'Main Agent',
    role: 'Root Agent',
    task: effectivePrompt,
    context: '',
    execution: 'root',
    parentAgentId: null,
    parentSessionId: null,
    rootSessionId: sessionId,
    sessionId: sessionId,
    depth: 0,
    agentType: 'root'
  };

  // Initialize Runtime execution context (preserve pre-initialized managed subagent state)
  var isManagedSubagent = Boolean(agentIdentity && agentIdentity.agentType === 'subagent');
  if (isContinuation || isManagedSubagent) {
    if (!runtime.getGoal(sessionId)) {
      runtime.setGoal(effectivePrompt, sessionId);
    }
  } else {
    runtime.initSession(userPrompt, sessionId);
  }
  runtime.initAgentIdentity(agentIdentity, sessionId);

  // Wrap sendEvent to also emit through the events.js bus.
  var _sendEventCallback = options.sendEvent || noop;
  function sendEvent(evt) {
    if (evt && typeof evt === 'object') {
      if (!evt.sessionId) {
        evt.sessionId = sessionId;
      }
      if (!evt.agentId) evt.agentId = agentIdentity.agentId;
      if (!evt.agentType) evt.agentType = agentIdentity.agentType;
      if (evt.parentAgentId === undefined) evt.parentAgentId = agentIdentity.parentAgentId || null;
      if (evt.parentSessionId === undefined) evt.parentSessionId = agentIdentity.parentSessionId || null;
      if (!evt.rootSessionId) evt.rootSessionId = agentIdentity.rootSessionId || sessionId;
    }
    emitAndForwardEvent(_sendEventCallback, evt);
  }
  var askPermission = options.askPermission || requestPermission;
  var signal = options.signal || null;
  var pauseSignal = options.pauseSignal || null;
  var maxIterations = config.maxIterations || MAX_ITERATIONS;

  var provider = createProvider(config);


  // ── Startup Context (knowledge, trace, goals, plan, MCP) ─────
  var startupCtx = await contextEngine.gatherStartupContext(
    effectivePrompt, userPrompt, workspace, sessionId,
    isContinuation, config, agentIdentity, options.images || [], sendEvent
  );
  var knowledge = startupCtx.knowledge;
  var currentPlan = startupCtx.currentPlan;
  var mcpCtx = startupCtx.mcpCtx;
  var activeTrace = startupCtx.activeTrace;


  var liveStartupCfg = appConfig.getConfig();
  var initialEnableTts = config.enableTts !== undefined ? config.enableTts : (liveStartupCfg.enableTts !== false);
  if (config.enableTts === undefined) config.enableTts = initialEnableTts;
  if (config.ttsRate === undefined) config.ttsRate = liveStartupCfg.ttsRate || 1.0;
  if (config.ttsVoice === undefined) config.ttsVoice = liveStartupCfg.ttsVoice || '';

  var messages = await buildMessages(userPrompt, {
    workspace: workspace,
    history: history,
    compactCheckpoint: options.compactCheckpoint || null,
    knowledge: knowledge,
    images: options.images || [],
    model: config.model,
    provider: config.provider,
    mcpContext: mcpCtx,
    enableTts: initialEnableTts,
    agentIdentity: agentIdentity,
    agentType: agentIdentity.agentType,
    shellName: terminalManager.getShellName(sessionId),
    platformName: terminalManager.getPlatformName()
  });

  var initialLength = messages.length;
  var sessionCtx = {
    plan: currentPlan,
    compactCheckpoint: options.compactCheckpoint || null,
    config: config,
    agentIdentity: agentIdentity,
    agentRunner: options.agentRunner || null,
    images: options.images || [],
    failedMutations: [],
    rootSessionId: options.rootSessionId || (agentIdentity && agentIdentity.rootSessionId) || (agentIdentity && agentIdentity.parentSessionId) || sessionId
  };
  function sendHistoryUpdate() {
    forwardHistoryUpdate(messages, initialLength, sendEvent, sessionCtx, config);
  }
  var baseStepOffset = (isContinuation && activeTrace && activeTrace.steps) ? activeTrace.steps.length : 0;

  var iteration = 0;
  var loopExitReason = 'max_iterations';
  var fullThinking = '';
  var fullContent = '';
  var tokenManager = createTokenManager();
  var sessionUsage = tokenManager.getSessionUsage();
  var lastActualPromptTokens = 0;
  var lastRawPromptEstimate = 0;
  var pendingSyncSubagents = [];

  var selectedModality = extractModelModality(config.model);


  // ── Direct Image / Video Generation (shortcircuit for non-chat models) ─
  // Note: mediaRuntime.handleDirectGeneration handles messages.push(assistantMediaMsg); and sendHistoryUpdate();
  if (selectedModality === 'image') {
    console.log('[AGENT LOOP] Direct Image Generation triggered for model: ' + config.model);
  } else if (selectedModality === 'video') {
    console.log('[AGENT LOOP] Direct Video Generation triggered for model: ' + config.model);
  }
  var directMediaResult = await mediaRuntime.handleDirectGeneration(
    selectedModality, provider, config, effectivePrompt,
    sessionId, agentIdentity, sendEvent, messages, sendHistoryUpdate
  );
  if (directMediaResult) return directMediaResult;



  try {
    while (iteration < maxIterations) {
      if (signal && (signal.stopped || signal.aborted)) {
        loopExitReason = 'stopped';
        console.log('[AGENT LOOP] Stop requested at iteration ' + iteration);
        return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
      }

      if (pauseSignal && pauseSignal.paused) {
        console.log('[AGENT LOOP] Subagent paused at iteration ' + iteration);
        agentState.transitionWithTrace('paused', sessionId, executionTrace);
        events.emit('state_changed', { state: 'paused', sessionId: sessionId });
        sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'paused', sessionId: sessionId, iteration: iteration });
        await pauseSignal.resumePromise;
        if (signal && (signal.stopped || signal.aborted)) {
          loopExitReason = 'stopped';
          return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
        }
        agentState.transitionWithTrace('thinking', sessionId, executionTrace);
        events.emit('state_changed', { state: 'thinking', sessionId: sessionId });
        sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'thinking', sessionId: sessionId, iteration: iteration });
      }

      iteration++;
      console.log('[AGENT LOOP] Iteration ' + iteration + '/' + maxIterations);
      sendEvent({
        type: EVENT_TYPES.AGENT_ITERATION,
        iteration: iteration,
        model: (config && config.model) || ''
      });

      agentState.transitionWithTrace('thinking', sessionId, executionTrace);
      events.emit('state_changed', { state: 'thinking', sessionId: sessionId });

      // ── Refresh iteration context (role, plan, goals, git, memory) ──
      await contextEngine.refreshIterationContext(messages, 'thinking', sessionCtx, sessionId, workspace);

      sendEvent({
        type: EVENT_TYPES.AGENT_STATUS,
        status: 'calling_api',
        model: (config && config.model) || '',
        provider: (config && config.provider) || '',
        sessionId: sessionId,
        iteration: iteration
      });

      var iterationStartInput = sessionUsage.prompt_tokens;
      var iterationStartOutput = sessionUsage.completion_tokens;

      var streamBuffer = '';
      var inThinkTag = false;
      var iterationThinking = '';
      var iterationContent = '';
      var toolCalls = [];
      var bufferedJsonContent = '';
      var isBufferingPotentialToolCall = false;

      var iterationThinkingKey = null;
      var currentPromptEstimate = 0;
      var currentOutputReservation = 0;
      var requestUsageStarted = false;
      var requestUsageFinalized = false;

      // Stream from provider
      try {
        var chatSignal = (signal && signal.signal) ? signal.signal : signal;
        var iterCfg = appConfig.getConfig();
        var iterEnableTts = iterCfg && iterCfg.enableTts !== undefined ? iterCfg.enableTts : (config && config.enableTts !== false);
        if (config) {
          config.enableTts = iterEnableTts;
          config.ttsRate = (iterCfg && iterCfg.ttsRate) || config.ttsRate || 1.0;
          config.ttsVoice = (iterCfg && iterCfg.ttsVoice !== undefined) ? iterCfg.ttsVoice : (config.ttsVoice || '');
        }
        var activeToolDefinitions = (config && config.enableTools === false) ? [] : getDefinitions({ agentType: (agentIdentity ? agentIdentity.agentType : 'root'), modelModality: extractModelModality(config && config.model), enableTts: Boolean(iterEnableTts) });
        var modelInputLimit = getExtensionModelInputLimit(config && config.model, config);
        currentOutputReservation = getOutputTokenReservation(config);
        var availableInputBudget = Math.max(1, modelInputLimit - currentOutputReservation);
        // Never auto-compact mid-loop during active agent iterations; only check before iteration 1 executes.
        if (iteration === 1) {
          var autoCompactRes = tryAutoCompactInLoop(messages, activeToolDefinitions, availableInputBudget, sendEvent, sessionCtx, sessionId);
          if (autoCompactRes.compacted) {
            dbg('[AGENT LOOP] Auto-compacted older context (' + autoCompactRes.checkpoint.id + ') to ~' + autoCompactRes.estimatedTokens + ' tokens');
            sendHistoryUpdate();
          }
        }
        var preflightTrim = autoTrimMessagesForContextLimit(messages, activeToolDefinitions, availableInputBudget);
        if (preflightTrim.evicted && sessionCtx) {
          sessionCtx.contextEvicted = true;
        }
        if (preflightTrim.trimmed) {
          dbg('[AGENT LOOP] Pre-flight trimmed ' + preflightTrim.truncatedCount + ' oversized payload(s) to ~' + preflightTrim.estimatedTokens + ' tokens');
          sendHistoryUpdate();
        }
        var currentRawPromptEstimate = preflightTrim.estimatedTokens;
        currentPromptEstimate = calibratePromptEstimate(currentRawPromptEstimate, lastActualPromptTokens, lastRawPromptEstimate);
        tokenManager.beginRequest();
        requestUsageStarted = true;
        sessionUsage = tokenManager.getSessionUsage();
        sessionUsage.context_limit = modelInputLimit;
        var estimatedContextUsage = getContextUsage(modelInputLimit, currentPromptEstimate, currentOutputReservation);
        sendEvent({
          type: 'context_estimate',
          context_tokens: estimatedContextUsage.requiredTokens,
          estimated_input_tokens: estimatedContextUsage.estimatedInput,
          reserved_output_tokens: estimatedContextUsage.reservedOutput,
          context_limit: modelInputLimit,
          requests: sessionUsage.requests,
          model: (config && config.model) || ''
        });
        var stream = provider.chat(config, messages, activeToolDefinitions, { signal: chatSignal });
        for await (var chunk of stream) {
          if (signal && (signal.stopped || signal.aborted)) {
            break;
          }
          dbg('[AGENT LOOP] AGENT RECEIVED =', JSON.stringify(chunk).substring(0, 500));
          // Streaming usage may arrive in repeated cumulative chunks; the manager adds only each request's new peak.
          if (chunk.usage) {
            var usageUpdate = tokenManager.updateUsage(chunk.usage);
            if (usageUpdate) {
              sessionUsage = usageUpdate.sessionUsage;
              sessionUsage.context_limit = modelInputLimit;
              if (usageUpdate.currentUsage.prompt_tokens > 0 && currentRawPromptEstimate > 0) {
                lastActualPromptTokens = usageUpdate.currentUsage.prompt_tokens;
                lastRawPromptEstimate = currentRawPromptEstimate;
              }
              sendEvent({
                type: 'usage',
                usage: usageUpdate.currentUsage,
                totalUsage: sessionUsage
              });
            }
          }
          // Handle thinking tokens
          if (chunk.thinking) {
            if (chunk.thinkingKey && !iterationThinkingKey) {
              iterationThinkingKey = chunk.thinkingKey;
            }
            iterationThinking += chunk.thinking;
            fullThinking += chunk.thinking;
            sendEvent({ message: { role: 'assistant', thinking: chunk.thinking, thinkingKey: chunk.thinkingKey || iterationThinkingKey || 'reasoning_content' } });
          }
          // Handle content with inline think tags (DeepSeek style)
          if (chunk.content) {
            var parsed = processThinkTags(chunk.content, inThinkTag, streamBuffer);
            inThinkTag = parsed.inThinkTag;
            streamBuffer = parsed.buffer;
            if (parsed.thinking) {
              iterationThinking += parsed.thinking;
              fullThinking += parsed.thinking;
              sendEvent({ message: { role: 'assistant', thinking: parsed.thinking, thinkingKey: iterationThinkingKey || 'reasoning_content' } });
            }
            if (parsed.content) {
              iterationContent += parsed.content;
              dbg('[AGENT LOOP] sendEvent content:', parsed.content.substring(0, 100));
              var trimmedCurrent = iterationContent.trimStart();
              if (!isBufferingPotentialToolCall && (trimmedCurrent.startsWith('{') || trimmedCurrent.startsWith('```json') || trimmedCurrent.startsWith('```\n{'))) {
                isBufferingPotentialToolCall = true;
              }
              if (isBufferingPotentialToolCall) {
                bufferedJsonContent += parsed.content;
              } else {
                sendEvent({ message: { role: 'assistant', content: parsed.content } });
              }
            }
          }

          if (chunk.tool_calls && chunk.tool_calls.length) {
            for (var tc of chunk.tool_calls) {
              var tcIndex = (typeof tc.index === 'number') ? tc.index : toolCalls.length;
              if (!toolCalls[tcIndex]) {
                toolCalls[tcIndex] = {
                  index: tcIndex,
                  id: tc.id,
                  type: tc.type || 'function',
                  function: {
                    name: (tc.function && tc.function.name) || tc.name || '',
                    arguments: ''
                  }
                };
              }
              var slot = toolCalls[tcIndex];
              if (tc.id) slot.id = tc.id;
              if (tc.type) slot.type = tc.type;
              if (tc.function) {
                if (tc.function.name) slot.function.name = tc.function.name;
                if (typeof tc.function.arguments === 'string') {
                  slot.function.arguments += tc.function.arguments;
                } else if (tc.function.arguments != null) {
                  try {
                    slot.function.arguments += JSON.stringify(tc.function.arguments);
                  } catch (_) {
                    // Intentionally fall back to string description if serialization fails
                    slot.function.arguments += String(tc.function.arguments);
                  }
                }
              } else if (tc.name) {
                slot.function.name = slot.function.name || tc.name;
                if (typeof tc.arguments === 'string') {
                  slot.function.arguments += tc.arguments;
                } else if (tc.arguments != null) {
                  try {
                    slot.function.arguments += JSON.stringify(tc.arguments);
                  } catch (_) {
                    // Intentionally fall back to string description if serialization fails
                    slot.function.arguments += String(tc.arguments);
                  }
                }
              }
            }

            var streamingView = [];
            for (var svIndex = 0; svIndex < toolCalls.length; svIndex++) {
              var tElement = toolCalls[svIndex];
              if (tElement) {
                streamingView.push({
                  index: tElement.index,
                  id: tElement.id,
                  type: tElement.type,
                  function: { name: tElement.function.name, arguments: tElement.function.arguments }
                });
              }
            }
            sendEvent({ message: { role: 'assistant', tool_calls: streamingView } });
          }
        }
        var requestOutputEstimate = Math.ceil((iterationContent.length + iterationThinking.length + streamBuffer.length) / 4);
        var completedRequestUsage = tokenManager.endRequest(currentPromptEstimate, requestOutputEstimate);
        requestUsageFinalized = true;
        sessionUsage = completedRequestUsage.sessionUsage;
        sessionUsage.context_limit = modelInputLimit;
        sendEvent({
          type: 'usage',
          usage: completedRequestUsage.currentUsage,
          totalUsage: sessionUsage
        });
      } catch (err) {
        if (requestUsageStarted && !requestUsageFinalized) {
          var failedRequestOutputEstimate = Math.ceil((iterationContent.length + iterationThinking.length + streamBuffer.length) / 4);
          var failedRequestUsage = tokenManager.endRequest(currentPromptEstimate, failedRequestOutputEstimate);
          requestUsageFinalized = true;
          sessionUsage = failedRequestUsage.sessionUsage;
          sessionUsage.context_limit = getExtensionModelInputLimit(config && config.model, config);
          sendEvent({
            type: 'usage',
            usage: failedRequestUsage.currentUsage,
            totalUsage: sessionUsage
          });
        }
        var errMsg = (err && err.message) ? err.message : String(err);
        // Self-healing: if error states it is an image model, fallback to provider.images
        if (errMsg.indexOf('is an image model') !== -1 || errMsg.indexOf('/v1/images/generations') !== -1) {
          console.log('[AGENT LOOP] 400 error caught: model is an image model. Auto-recovering via provider.images...');
          try {
            var recImg = await provider.images(config, effectivePrompt);
            if (recImg) {
              var recSaved = await mediaManager.saveMediaFromDataOrUrl(null, sessionId, recImg, 'png');
              var recPath = recSaved ? recSaved.filePath : (typeof recImg === 'string' ? recImg : 'image.png');
              var recMd = '![Generated Image](' + recPath + ')\n\n*Auto-routed to /v1/images/generations for ' + config.model + '*';
              sendEvent({
                message: {
                  role: 'assistant',
                  content: recMd,
                  media: { type: 'image', filePath: recPath, filename: recSaved ? recSaved.filename : 'image.png' }
                }
              });
              agentState.transitionWithTrace('completed', sessionId, executionTrace);
              executionTrace.finishRun(sessionId, 'completed');
              sendEvent({ type: EVENT_TYPES.AGENT_DONE, reason: 'completed', content: recMd, thinking: '' });
              return { content: recMd, thinking: '', done: true, stopped: false };
            }
          } catch (recErr) {
            console.warn('[AGENT LOOP] Image auto-recovery failed:', recErr.message);
          }
        }
        // Self-healing: if error states it is a video model, fallback to provider.videos
        if (errMsg.indexOf('is a video model') !== -1 || errMsg.indexOf('/v1/videos') !== -1) {
          console.log('[AGENT LOOP] 400 error caught: model is a video model. Auto-recovering via provider.videos...');
          try {
            var recVid = await provider.videos(config, effectivePrompt);
            if (recVid) {
              var recVidSaved = await mediaManager.saveMediaFromDataOrUrl(null, sessionId, recVid, 'mp4');
              var recVidPath = recVidSaved ? recVidSaved.filePath : (typeof recVid === 'string' ? recVid : 'video.mp4');
              var recVidMd = '![Generated Video](' + recVidPath + ')\n\n*Generated with ' + config.model + ' (Auto-routed to /v1/videos)*';
              sendEvent({
                message: {
                  role: 'assistant',
                  content: recVidMd,
                  media: { type: 'video', filePath: recVidPath, filename: recVidSaved ? recVidSaved.filename : 'video.mp4' }
                }
              });
              agentState.transitionWithTrace('completed', sessionId, executionTrace);
              executionTrace.finishRun(sessionId, 'completed');
              sendEvent({ type: EVENT_TYPES.AGENT_DONE, reason: 'completed', content: recVidMd, thinking: '' });
              return { content: recVidMd, thinking: '', done: true, stopped: false };
            }
          } catch (recVidErr) {
            console.warn('[AGENT LOOP] Video auto-recovery failed:', recVidErr.message);
          }
        }

        if (signal && (signal.stopped || signal.aborted)) {
          console.log('[AGENT LOOP] Stop/abort caught in stream catch block');
          return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
        }

        var estimatedTokens = currentPromptEstimate || estimatePromptTokens(messages, []);
        var parsedStreamLimit = parseContextLimitErrorTokens(err && err.message ? err.message : '');
        var effectiveErrorTokens = parsedStreamLimit.actualTokens > 0 ? parsedStreamLimit.actualTokens : estimatedTokens;
        var effectiveErrorLimit = parsedStreamLimit.limitTokens > 0 ? parsedStreamLimit.limitTokens : getExtensionModelInputLimit(config && config.model, config);
        if (effectiveErrorTokens > 0 || (sessionUsage && sessionUsage.requests > 0)) {
          sendEvent({
            type: 'context_estimate',
            context_tokens: effectiveErrorTokens + currentOutputReservation,
            estimated_input_tokens: effectiveErrorTokens,
            reserved_output_tokens: currentOutputReservation,
            context_limit: effectiveErrorLimit,
            requests: (sessionUsage && sessionUsage.requests) || 0,
            model: (config && config.model) || ''
          });
        }
        var transparentErrMsg = formatAgentApiError(err, config, effectiveErrorTokens, iteration);

        agentState.transitionWithTrace('failed', sessionId, executionTrace);
        events.emit('state_changed', { state: 'failed', sessionId: sessionId });
        events.emit('agent:' + EVENT_TYPES.AGENT_ERROR, { type: EVENT_TYPES.AGENT_ERROR, message: transparentErrMsg, sessionId: sessionId });
        try {
          err.message = transparentErrMsg;
        } catch (_) {
          /* ignore read-only error object */
        }
        throw err;
      }

      if (signal && (signal.stopped || signal.aborted)) {
        console.log('[AGENT LOOP] Stop requested after/during stream');
        return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
      }

      // Flush remaining buffer
      if (streamBuffer.length > 0) {
        if (inThinkTag) {
          iterationThinking += streamBuffer;
          fullThinking += streamBuffer;
          sendEvent({ message: { role: 'assistant', thinking: streamBuffer, thinkingKey: iterationThinkingKey || 'reasoning_content' } });
        } else {
          iterationContent += streamBuffer;
          if (isBufferingPotentialToolCall) {
            bufferedJsonContent += streamBuffer;
          } else {
            sendEvent({ message: { role: 'assistant', content: streamBuffer } });
          }
        }
      }

      if (!iterationContent && !iterationThinking && toolCalls.length === 0 && (!signal || (!signal.stopped && !signal.aborted))) {
        var emptyMsg = 'The model returned an empty response. It may have closed the connection prematurely or does not support tool calling.';
        agentState.transitionWithTrace('failed', sessionId, executionTrace);
        events.emit('state_changed', { state: 'failed', sessionId: sessionId });
        events.emit('agent:' + EVENT_TYPES.AGENT_ERROR, { type: EVENT_TYPES.AGENT_ERROR, message: emptyMsg, sessionId: sessionId });
        throw new Error(emptyMsg);
      }

      var completedToolCalls = [];
      for (var tcIndex = 0; tcIndex < toolCalls.length; tcIndex++) {
        var t = toolCalls[tcIndex];
        if (!t) continue;

        var rawArgs = t.function && t.function.arguments;
        var parsedRes = robustParseToolArguments(rawArgs, t.function && t.function.name);
        for (var pIdx = 0; pIdx < parsedRes.argsList.length; pIdx++) {
          var pArgs = parsedRes.argsList[pIdx];
          var callId = (parsedRes.argsList.length > 1) ? ((t.id || ('call_' + iteration + '_' + tcIndex)) + '_' + pIdx) : (t.id || ('call_' + iteration + '_' + tcIndex));
          completedToolCalls.push({
            id: callId,
            type: t.type,
            function: {
              name: t.function && t.function.name,
              arguments: pArgs
            }
          });
        }
      }

      if (completedToolCalls.length === 0 && iterationContent) {
        var fallbackTools = extractFallbackToolCalls(iterationContent, activeToolDefinitions, iteration);
        if (fallbackTools && fallbackTools.toolCalls && fallbackTools.toolCalls.length) {
          console.log('[AGENT LOOP] Recovered ' + fallbackTools.toolCalls.length + ' tool call(s) from JSON content fallback');
          iterationContent = fallbackTools.cleanedContent;
          for (var fbIdx = 0; fbIdx < fallbackTools.toolCalls.length; fbIdx++) {
            var fbT = fallbackTools.toolCalls[fbIdx];
            var fbArgsRes = robustParseToolArguments(fbT.function.arguments, fbT.function.name);
            for (var fbP = 0; fbP < fbArgsRes.argsList.length; fbP++) {
              completedToolCalls.push({
                id: fbT.id + (fbArgsRes.argsList.length > 1 ? ('_' + fbP) : ''),
                type: 'function',
                function: {
                  name: fbT.function.name,
                  arguments: fbArgsRes.argsList[fbP]
                }
              });
            }
          }
          if (fallbackTools.cleanedContent && fallbackTools.cleanedContent.trim()) {
            sendEvent({ message: { role: 'assistant', content: fallbackTools.cleanedContent } });
          }
        } else if (isBufferingPotentialToolCall && bufferedJsonContent) {
          sendEvent({ message: { role: 'assistant', content: bufferedJsonContent } });
        }
      } else if (isBufferingPotentialToolCall && bufferedJsonContent) {
        sendEvent({ message: { role: 'assistant', content: bufferedJsonContent } });
      }
      if (iterationContent) {
        fullContent += iterationContent;
      }
      bufferedJsonContent = '';
      isBufferingPotentialToolCall = false;

      try {
        var sysMsg = '';
        var toolResMsg = '';
        for (var mIdx = 0; mIdx < messages.length; mIdx++) {
          if (messages[mIdx].role === 'system') sysMsg = messages[mIdx].content;
          if (messages[mIdx].role === 'tool') toolResMsg += messages[mIdx].content + '\n';
        }

        var decisionList = [];
        for (var dt = 0; dt < completedToolCalls.length; dt++) {
          var dtName = completedToolCalls[dt].function && completedToolCalls[dt].function.name;
          if (dtName) decisionList.push('Call ' + dtName);
        }
        var decisionText = decisionList.length ? decisionList.join(', ') : (iterationContent ? 'Generate response' : 'Thinking');

        var traceStepIndex = baseStepOffset + iteration;
        var updatedLlmTrace = executionTrace.recordLLMCall(sessionId, traceStepIndex, {
          model: config.model,
          provider: config.provider,
          messages: {
            system: sysMsg ? 'System instructions (' + Math.round(sysMsg.length / 4) + ' tokens)' : '',
            user: userPrompt || effectivePrompt,
            toolResults: toolResMsg ? toolResMsg.trim() : null
          },
          thinking: iterationThinking || fullThinking,
          decision: decisionText,
          tokens: {
            input: (sessionUsage.prompt_tokens - iterationStartInput) || Math.round(JSON.stringify(messages).length / 4),
            output: (sessionUsage.completion_tokens - iterationStartOutput) || Math.round(((iterationContent || '').length + (iterationThinking || '').length) / 4)
          },
          durationMs: 0
        });
        if (updatedLlmTrace) {
          sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: updatedLlmTrace });
        }
      } catch (_) {
        // Intentionally ignored to allow safe execution fallback
      }


      if (completedToolCalls.length === 0) {
        // ── Wait for pending sync subagents before concluding ──────
        var subagentConsumed = await delegationEngine.waitForPendingSubagents(
          pendingSyncSubagents, sessionId, sendEvent, messages, sendHistoryUpdate, signal
        );
        if (subagentConsumed) {
          iterationContent = '';
          fullContent = '';
          maxIterations = Math.max(maxIterations, iteration + 2);
          continue;
        }

        // ── Force a concluding response from LLM if last message was a tool ──
        if (messages.length > 0 && messages[messages.length - 1].role === 'tool' && (!iterationContent || !iterationContent.trim()) && (!iterationThinking || !iterationThinking.trim())) {
          var conclusion = await decisionEngine.forceConclusion(
            provider, config, messages, activeToolDefinitions, signal, sendEvent
          );
          if (conclusion && conclusion.content && conclusion.content.trim()) {
            iterationContent = conclusion.content;
            fullContent += conclusion.content;
            if (conclusion.thinking) {
              iterationThinking += conclusion.thinking;
              fullThinking += conclusion.thinking;
            }
          }
        }

        var hasReviewIssues = false;
        try {
          agentState.transitionWithTrace('reviewing', sessionId, executionTrace);
          events.emit('state_changed', { state: 'reviewing', sessionId: sessionId });

          var modifiedFiles = memoryManager.getAllChangedFiles(sessionId);
          var reviewReport = await reviewEngine.reviewChanges(workspace, modifiedFiles);
          if (reviewReport && !reviewReport.passed) {
            sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'reviewing' });

            // Fixation protection & refinement check
            var limitExceeded = false;
            var failedFiles = [];
            for (var fi = 0; fi < reviewReport.issues.length; fi++) {
              var issue = String(reviewReport.issues[fi] || '');
              var issueMatch = issue.match(/^([a-zA-Z]:[\\/][^:\n]+|[^:\n]+)/);
              var filePath = issueMatch ? issueMatch[1].trim() : issue.trim();
              sessionCtx.reviewCounts = sessionCtx.reviewCounts || {};
              sessionCtx.reviewCounts[filePath] = (sessionCtx.reviewCounts[filePath] || 0) + 1;
              if (sessionCtx.reviewCounts[filePath] > 2) {
                limitExceeded = true;
                failedFiles.push(filePath);
              }
            }

            if (!limitExceeded) {
              hasReviewIssues = true;
              console.log('[AGENT LOOP] Review failed. Injecting feedback and repeating iteration.');
              var feedbackMsg = {
                role: 'user',
                source: 'runtime_feedback',
                feedbackType: 'verification_review',
                isSystemFeedback: true,
                content: '[SYSTEM RUNTIME NOTICE: CODE REVIEW FEEDBACK]\n## ⚠️ CODE REVIEW WARNING\nThe self-reflection check detected issues in your changes:\n' +
                         reviewReport.issues.map(formatReviewIssueItem).join('\n') +
                         '\n\nPlease address these issues (such as resolving compiler/diagnostic errors, fixing syntax, removing placeholders, resolving empty catch blocks, or correcting credential leaks) in the next iteration.'
              };
              messages.push(feedbackMsg);
              sendHistoryUpdate();
            } else {
              console.warn('[AGENT LOOP] Fixation protection triggered for files: ' + failedFiles.join(', ') + '. Skipping further refinement.');
            }
          }
        } catch (_) {
          // Intentionally ignored to allow safe execution fallback
        }

        if (hasReviewIssues) {
          continue;
        }

        agentState.transitionWithTrace('completed', sessionId, executionTrace);
        events.emit('state_changed', { state: 'completed', sessionId: sessionId });

        var assistantMsg = { role: 'assistant', content: iterationContent || '' };
        if (iterationThinking) {
          assistantMsg.thinking = iterationThinking;
        } else if (fullThinking && !hasPriorThinkingInTurn(messages)) {
          assistantMsg.thinking = fullThinking;
        }
        if (iterationThinkingKey) {
          assistantMsg.thinkingKey = iterationThinkingKey;
        }
        messages.push(assistantMsg);
        sendHistoryUpdate();

        try {
          executionTrace.recordFinalResponse(sessionId, {
            text: fullContent,
            thinking: fullThinking,
            durationMs: 0
          });
          var effUsage = getEffectiveSessionUsage(sessionUsage, activeTrace);
          var finishedTrace = executionTrace.finishRun(sessionId, 'completed', {
            totalTokens: effUsage
          });
          executionTrace.saveTraceToDisk(null, sessionId);
          if (finishedTrace) {
            sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: finishedTrace });
          }
        } catch (_) {
          // Intentionally ignored to allow safe execution fallback
        }

        try {
          autoCompletePlanOnDone(sessionCtx, sessionId, sendEvent);
        } catch (_) {
          // Intentionally ignored to allow safe execution fallback
        }

        var modifiedCount = modifiedFiles ? modifiedFiles.length : 0;
        var failedMutationsCount = (sessionCtx.failedMutations && sessionCtx.failedMutations.length) || 0;
        var verificationRan = Boolean(sessionCtx.verificationRan);
        var verificationPassed = Boolean(sessionCtx.verificationPassed);

        var isTrulyVerified = (!hasReviewIssues) && (failedMutationsCount === 0) &&
          (modifiedCount === 0 ? true : (verificationRan && verificationPassed));

        var completionEvidence = {
          modelCompleted: true,
          reviewPassed: !hasReviewIssues,
          modifiedFilesCount: modifiedCount,
          failedMutationsCount: failedMutationsCount,
          verification: {
            required: modifiedCount > 0,
            executed: verificationRan,
            passed: verificationPassed
          },
          unverifiedChanges: modifiedCount > 0 && !verificationRan,
          verified: isTrulyVerified
        };

        var executionReportText = formatExecutionReport();
        sendEvent({
          type: EVENT_TYPES.AGENT_DONE,
          reason: 'completed',
          content: fullContent,
          thinking: fullThinking,
          thinkingKey: iterationThinkingKey || 'reasoning_content',
          report: executionReportText,
          completionEvidence: completionEvidence
        });
        loopExitReason = 'completed';
        return {
          content: fullContent,
          thinking: fullThinking,
          done: true,
          verified: completionEvidence.verified,
          completionEvidence: completionEvidence,
          report: executionReportText,
          toolFailures: sessionCtx.failedMutations
        };
      }

      agentState.transitionWithTrace('executing', sessionId, executionTrace);
      events.emit('state_changed', { state: 'executing', sessionId: sessionId });
      sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'executing_tools', count: completedToolCalls.length });

      var traceStepIndex = baseStepOffset + iteration;
      var results = [];

      var allReadOnly = true;
      for (var tpiCheck = 0; tpiCheck < completedToolCalls.length; tpiCheck++) {
        var fnName = (completedToolCalls[tpiCheck].function && completedToolCalls[tpiCheck].function.name) || '';
        if (!isReadOnlyTool(fnName)) {
          allReadOnly = false;
          break;
        }
      }

      if (allReadOnly && completedToolCalls.length > 1) {
        var parallelExecPromises = [];
        for (var pIdx = 0; pIdx < completedToolCalls.length; pIdx++) {
          parallelExecPromises.push(
            executeSingleToolCall(
              workspace, sessionId, traceStepIndex, sendEvent, askPermission,
              userPrompt || effectivePrompt, history, sessionCtx,
              completedToolCalls[pIdx], pIdx, signal
            )
          );
        }
        results = await Promise.all(parallelExecPromises);
      } else {
        for (var tpi = 0; tpi < completedToolCalls.length; tpi++) {
          var singleResult = await executeSingleToolCall(
            workspace, sessionId, traceStepIndex, sendEvent, askPermission,
            userPrompt || effectivePrompt, history, sessionCtx,
            completedToolCalls[tpi], tpi, signal
          );
          results.push(singleResult);
        }
      }

      var toolResults = [];
      var allCheckpoints = [];
      for (var ri = 0; ri < results.length; ri++) {
        toolResults.push({
          tool_name: results[ri].tool_name,
          tool_call_id: results[ri].tool_call_id,
          formattedResult: results[ri].formattedResult,
          result: results[ri].result
        });
        if (results[ri].checkpoints && results[ri].checkpoints.length) {
          allCheckpoints = allCheckpoints.concat(results[ri].checkpoints);
        }
      }

      if (allCheckpoints.length) {
        sendEvent({ type: 'checkpoints_created', checkpoints: allCheckpoints });
      }

      for (var vrIdx = 0; vrIdx < results.length; vrIdx++) {
        var rItem = results[vrIdx];
        var tcItem = completedToolCalls[vrIdx];
        var parsedArgs = (tcItem && tcItem.function && tcItem.function.arguments) || {};
        if (isVerificationToolOrCommand(rItem.tool_name, parsedArgs)) {
          sessionCtx.verificationRan = true;
          if (rItem.result && rItem.result.success !== false && (rItem.result.exit_code === undefined || rItem.result.exit_code === 0)) {
            sessionCtx.verificationPassed = true;
          } else {
            sessionCtx.verificationPassed = false;
          }
        }
      }

      currentPlan = sessionCtx.plan;
      try {
        autoUpdatePlanOnToolSuccess(sessionCtx, sessionId, results, sendEvent);
      } catch (_) {
        // Intentionally ignored to allow safe execution fallback
      }
      currentPlan = sessionCtx.plan;

      var assistantToolCalls = [];
      for (var atIndex = 0; atIndex < completedToolCalls.length; atIndex++) {
        var tObj = completedToolCalls[atIndex];
        var toolArgs = (tObj.function && tObj.function.arguments) || {};
        var argsString = typeof toolArgs === 'string' ? toolArgs : JSON.stringify(toolArgs);
        assistantToolCalls.push({
          id: tObj.id,
          type: tObj.type || 'function',
          function: {
            name: tObj.function && tObj.function.name,
            arguments: argsString
          }
        });
      }

      // ── Track spawned subagents + collect already-finished ones ──
      delegationEngine.trackSpawnedSubagents(completedToolCalls, pendingSyncSubagents, results);
      var finishedSubagents = delegationEngine.collectFinishedSubagents(pendingSyncSubagents, sessionId, sendEvent);
      for (var faIdx = 0; faIdx < finishedSubagents.additionalToolCalls.length; faIdx++) {
        assistantToolCalls.push(finishedSubagents.additionalToolCalls[faIdx]);
        toolResults.push(finishedSubagents.additionalToolResults[faIdx]);
      }

      if (!iterationContent) {
        var autoReason = delegationEngine.getDelegationReason(completedToolCalls);

        if (autoReason) {
          iterationContent = autoReason;
          sendEvent({ message: { role: 'assistant', content: autoReason } });
        }
      }

      var assistantMsg = { role: 'assistant', content: iterationContent || (assistantToolCalls.length ? null : '') };
      if (iterationThinking) assistantMsg.thinking = iterationThinking;
      if (iterationThinkingKey) assistantMsg.thinkingKey = iterationThinkingKey;
      if (assistantToolCalls.length) assistantMsg.tool_calls = assistantToolCalls;
      messages.push(assistantMsg);
      sendHistoryUpdate();

      dbg('[AGENT LOOP] Messages updated. Total messages:', messages.length, 'Tool results count:', toolResults.length);
      for (var j = 0; j < toolResults.length; j++) {
        var toolMsg = {
          role: 'tool',
          tool_call_id: toolResults[j].tool_call_id,
          content: toolResults[j].formattedResult,
          tool_name: toolResults[j].tool_name,
          result: toolResults[j].result
        };
        messages.push(toolMsg);
      }

      // Check repetitive failure circuit breaker and loop hygiene
      var repeatWarning = null;
      for (var chkIdx = 0; chkIdx < results.length; chkIdx++) {
        var resObj = results[chkIdx];
        var tcItem = completedToolCalls[chkIdx];
        var toolArgs = tcItem && tcItem.function ? tcItem.function.arguments : {};

        var hygieneMsg = checkLoopHygiene(
          sessionCtx,
          resObj.tool_name,
          toolArgs,
          resObj.result,
          resObj.formattedResult
        );
        if (hygieneMsg) {
          repeatWarning = hygieneMsg;
          break;
        }

        var failWarnMsg = checkToolFailureRepetition(
          sessionCtx,
          resObj.tool_name,
          toolArgs,
          resObj.result
        );
        if (failWarnMsg) {
          repeatWarning = failWarnMsg;
          break;
        }
      }

      if (repeatWarning) {
        messages.push({
          role: 'user',
          source: 'runtime_feedback',
          feedbackType: 'loop_hygiene',
          isSystemFeedback: true,
          content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\n' + repeatWarning
        });
      }

      sendHistoryUpdate();
      dbg('[AGENT LOOP] End of iteration', iteration, '- next iteration starting...');
    }
  } catch (err) {
    loopExitReason = 'failed';
    console.error('[AGENT LOOP] Error in loop:', err);
    if (!agentState.isTerminal(sessionId)) {
      agentState.transitionWithTrace('failed', sessionId, executionTrace);
      events.emit('state_changed', { state: 'failed', sessionId: sessionId });
    }
    try {
      var errText = err ? (err.message || String(err)) : 'Unknown error';
      executionTrace.recordFinalResponse(sessionId, {
        text: errText,
        thinking: fullThinking,
        error: errText,
        durationMs: 0
      });
      var effFailedUsage = getEffectiveSessionUsage(sessionUsage, activeTrace);
      var failedTrace = executionTrace.finishRun(sessionId, 'failed', {
        error: errText,
        totalTokens: effFailedUsage
      });
      executionTrace.saveTraceToDisk(null, sessionId);
      if (failedTrace) {
        sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: failedTrace });
      }
    } catch (_) {
      // Intentionally ignored to allow safe execution fallback
    }
    throw err;
  } finally {
    console.log('[AGENT LOOP] Loop exited: ' + loopExitReason + ' after ' + iteration + ' iteration(s).');
    sendHistoryUpdate();
  }

  if (!agentState.isTerminal(sessionId)) {
    agentState.transitionWithTrace('max_iterations', sessionId, executionTrace);
    events.emit('state_changed', { state: 'max_iterations', sessionId: sessionId });
  }

  try {
    executionTrace.recordFinalResponse(sessionId, {
      text: fullContent,
      thinking: fullThinking,
      durationMs: 0
    });
    var effMaxUsage = getEffectiveSessionUsage(sessionUsage, activeTrace);
    var maxTrace = executionTrace.finishRun(sessionId, 'max_iterations', {
      totalTokens: effMaxUsage
    });
    executionTrace.saveTraceToDisk(null, sessionId);
    if (maxTrace) {
      sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: maxTrace });
    }
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  sendEvent({
    type: EVENT_TYPES.AGENT_DONE,
    reason: 'max_iterations',
    content: fullContent + '\n\nMaximum agent iterations reached (' + maxIterations + '). The task may not be complete. Do you want me to continue?',
    thinking: fullThinking
  });
  return { content: fullContent, thinking: fullThinking, done: false, maxReached: true, toolFailures: sessionCtx.failedMutations };
}

var THINK_TAG_PAIRS = [
  { open: '\uE000', close: '\uE001' },
  { open: '<think>', close: '</think>' },
  { open: '<thought>', close: '</thought>' },
  { open: '<thinking>', close: '</thinking>' },
  { open: '<reasoning>', close: '</reasoning>' }
];

function processThinkTags(text, inThinkTag, buffer) {
  var contentPart = '';
  var thinkingPart = '';
  buffer += text;

  while (true) {
    if (!inThinkTag) {
      var startIdx = -1;
      var matchedPair = null;

      for (var pi = 0; pi < THINK_TAG_PAIRS.length; pi++) {
        var pair = THINK_TAG_PAIRS[pi];
        var idx = buffer.indexOf(pair.open);
        if (idx !== -1 && (startIdx === -1 || idx < startIdx)) {
          startIdx = idx;
          matchedPair = pair;
        }
      }

      if (startIdx !== -1 && matchedPair) {
        contentPart += buffer.substring(0, startIdx);
        inThinkTag = matchedPair.close;
        buffer = buffer.substring(startIdx + matchedPair.open.length);
      } else {
        var partialLen = 0;
        for (var i = 1; i <= Math.min(buffer.length, 11); i++) {
          var tail = buffer.slice(-i);
          var hasMatch = false;
          for (var p2 = 0; p2 < THINK_TAG_PAIRS.length; p2++) {
            if (THINK_TAG_PAIRS[p2].open.startsWith(tail)) {
              hasMatch = true;
              break;
            }
          }
          if (hasMatch) {
            partialLen = i;
            break;
          }
        }
        contentPart += buffer.substring(0, buffer.length - partialLen);
        buffer = buffer.substring(buffer.length - partialLen);
        break;
      }
    } else {
      var closeTag = (typeof inThinkTag === 'string') ? inThinkTag : '</think>';
      var endIdx = buffer.indexOf(closeTag);
      var closeLen = closeTag.length;

      if (endIdx === -1) {
        for (var cpi = 0; cpi < THINK_TAG_PAIRS.length; cpi++) {
          var cPair = THINK_TAG_PAIRS[cpi];
          var altIdx = buffer.indexOf(cPair.close);
          if (altIdx !== -1 && (endIdx === -1 || altIdx < endIdx)) {
            endIdx = altIdx;
            closeLen = cPair.close.length;
          }
        }
      }

      if (endIdx !== -1) {
        thinkingPart += buffer.substring(0, endIdx);
        inThinkTag = false;
        buffer = buffer.substring(endIdx + closeLen);
      } else {
        var partialLen2 = 0;
        for (var k = 1; k <= Math.min(buffer.length, 12); k++) {
          var tail2 = buffer.slice(-k);
          var hasCloseMatch = false;
          if (closeTag.startsWith(tail2)) {
            hasCloseMatch = true;
          } else {
            for (var cpi2 = 0; cpi2 < THINK_TAG_PAIRS.length; cpi2++) {
              if (THINK_TAG_PAIRS[cpi2].close.startsWith(tail2)) {
                hasCloseMatch = true;
                break;
              }
            }
          }
          if (hasCloseMatch) {
            partialLen2 = k;
            break;
          }
        }
        thinkingPart += buffer.substring(0, buffer.length - partialLen2);
        buffer = buffer.substring(buffer.length - partialLen2);
        break;
      }
    }
  }

  return { content: contentPart, thinking: thinkingPart, inThinkTag: inThinkTag, buffer: buffer };
}

export {
  checkLoopHygiene,
  normalizeToolOutput,
  cleanToolArgs,
  estimatePromptTokens,
  calibratePromptEstimate,
  parseContextLimitErrorTokens,
  formatAgentApiError,
  getExtensionModelInputLimit,
  tryAutoCompactInLoop,
  evictOldestTurnOrToolGroup,
  autoTrimMessagesForContextLimit,
  extractCleanUiMessagesForSync,
  getEffectiveSessionUsage
};

