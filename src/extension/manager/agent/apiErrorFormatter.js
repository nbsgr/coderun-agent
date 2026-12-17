// apiErrorFormatter.js
// Formats user-readable API errors and handles self-healing image/video endpoint auto-recovery.
// Pure functions, traditional function declarations only.

import { EVENT_TYPES } from '../../agents/config/constants.js';
import * as agentState from '../../agents/state/agentState.js';
import * as executionTrace from '../../execution/executionTrace.js';
import * as mediaManager from '../../media/mediaManager.js';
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

export async function attemptMediaAutoRecovery(errMsg, provider, config, effectivePrompt, sessionId, sendEvent, signal) {
  if (errMsg.indexOf('is an image model') !== -1 || errMsg.indexOf('/v1/images/generations') !== -1) {
    console.log('[AGENT LOOP] 400 error caught: model is an image model. Auto-recovering via provider.images...');
    try {
      var recImg = await provider.images(config, effectivePrompt);
      if (signal?.aborted || signal?.stopped || agentState.isTerminal(sessionId)) return null;
      if (recImg) {
        var recSaved = await mediaManager.saveMediaFromDataOrUrl(null, sessionId, recImg, 'png');
        if (signal?.aborted || signal?.stopped || agentState.isTerminal(sessionId)) return null;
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

  if (errMsg.indexOf('is a video model') !== -1 || errMsg.indexOf('/v1/videos') !== -1) {
    console.log('[AGENT LOOP] 400 error caught: model is a video model. Auto-recovering via provider.videos...');
    try {
      var recVid = await provider.videos(config, effectivePrompt);
      if (signal?.aborted || signal?.stopped || agentState.isTerminal(sessionId)) return null;
      if (recVid) {
        var recVidSaved = await mediaManager.saveMediaFromDataOrUrl(null, sessionId, recVid, 'mp4');
        if (signal?.aborted || signal?.stopped || agentState.isTerminal(sessionId)) return null;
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
  return null;
}
