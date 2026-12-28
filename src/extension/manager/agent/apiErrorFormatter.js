// apiErrorFormatter.js
// Formats user-readable API errors and handles self-healing image/video endpoint auto-recovery.
// Pure functions, traditional function declarations only.

import * as mediaRuntime from '../../agents/orchestration/mediaRuntime.js';
import * as te from './tokenEstimator.js';

// ==========================================
// API ERROR FORMATTING & MEDIA RECOVERY
// ==========================================

export function formatAgentApiError(err, config, currentTokens) {
  if (!err) return 'Unknown error occurred while calling the model API.';

  var rawMsg = (err && err.message) ? String(err.message) : String(err || '');
  var causeMsg = (err && err.cause && err.cause.message) ? String(err.cause.message) : '';
  var errCode = (err && err.code) || (err && err.cause && err.cause.code) || '';
  var errStatus = (err && err.status) || (err && err.statusCode) || (err && err.response && err.response.status) || '';
  var errType = (err && err.type) || (err && err.error && err.error.type) || (err && err.name) || '';
  var errDetails = (err && err.error && (err.error.message || err.error.code)) || '';

  var modelName = (config && config.model) || 'Model';
  var parsedErrInfo = te.parseContextLimitErrorTokens(rawMsg || errDetails || '');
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

  var isBudgetImpossible = errCode === 'BUDGET_IMPOSSIBLE' ||
    rawMsg.toLowerCase().indexOf('exceeds model input budget') !== -1;
  if (isBudgetImpossible) {
    return 'Cannot fit prompt and required system context within ' + modelName + '\'s input budget' + tokenInfo + '.\n\n' +
      '• Cause: Fixed context (system instructions, user rules, active tool schemas, and pinned goal) already exceeds the model\'s effective input window even after emergency compaction.\n' +
      (rawMsg ? ('• Details: ' + rawMsg + '\n') : '') +
      '• What you can do: Disable unused MCP servers/tools, shorten oversized user rules or prompt text, start a new chat, or configure a larger contextLength / num_ctx for this model.';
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

  var combined = parts.join(': ');
  var lowerCombined = combined.toLowerCase();
  if (
    (lowerCombined.indexOf('reasoning_effort') !== -1 && lowerCombined.indexOf('function tools') !== -1) ||
    lowerCombined.indexOf('/v1/responses') !== -1
  ) {
    combined += '\n• Recommendation: Set API Type to "OpenAI Responses (/v1/responses)" for compatible providers, or change "Reasoning Effort" to "none" in Settings if this endpoint only supports /v1/chat/completions.';
  }

  return combined;
}

export async function attemptMediaAutoRecovery(errMsg, provider, config, effectivePrompt, sessionId, sendEvent, signal, turn) {
  var modality;
  if (errMsg.includes('is an image model') || errMsg.includes('/v1/images/generations')) {
    modality = 'image';
  } else if (errMsg.includes('is a video model') || errMsg.includes('/v1/videos')) {
    modality = 'video';
  } else {
    return null;
  }

  // Recovered media must enter the same journal and history as direct generation.
  var result = await mediaRuntime.handleDirectGeneration(
    modality, provider, config, effectivePrompt, sessionId, null, sendEvent,
    turn?.messages, turn?.sendHistoryUpdate, { signal, history: turn?.sessionCtx?.immutableUiMessages }
  );
  return result?.stopped ? null : result;
}
