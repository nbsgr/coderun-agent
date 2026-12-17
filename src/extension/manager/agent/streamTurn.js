// streamTurn.js
// Streams one model response turn, parses think/tool_call chunks, tracks token usage, and recovers errors.
// Pure functions, traditional function declarations only.

import { EVENT_TYPES } from '../../agents/config/constants.js';
import * as events from '../../agents/state/events.js';
import * as agentState from '../../agents/state/agentState.js';
import * as executionTrace from '../../execution/executionTrace.js';
import { getContextUsage } from '../../agents/state/tokenManager.js';
import { robustParseToolArguments } from '../../tools/toolExecutor.js';
import * as te from './tokenEstimator.js';
import * as cb from './contextBudgetGuard.js';
import * as tp from './thinkTagParser.js';
import * as ae from './apiErrorFormatter.js';

// ==========================================
// STREAMING MODEL TURN & RECOVERY
// ==========================================

function accumulateChunkToolCalls(chunkToolCalls, toolCalls) {
  for (var tc of chunkToolCalls) {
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
    // Retain provider metadata even if it arrives after the argument fragments.
    for (var field of Object.keys(tc)) {
      if (field !== 'function' && field !== 'arguments' && tc[field] !== undefined) slot[field] = tc[field];
    }
    if (tc.id) slot.id = tc.id;
    if (tc.type) slot.type = tc.type;
    if (tc.function) {
      if (tc.function.name) slot.function.name = tc.function.name;
      if (typeof tc.function.arguments === 'string') {
        slot.function.arguments += tc.function.arguments;
      } else if (tc.function.arguments != null) {
        try {
          slot.function.arguments += JSON.stringify(tc.function.arguments);
        } catch (serErr) {
          console.debug('[AGENT LOOP] Non-JSON tool arg serialized as string:', serErr ? serErr.message : serErr);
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
        } catch (serErr2) {
          console.debug('[AGENT LOOP] Non-JSON tool arg serialized as string:', serErr2 ? serErr2.message : serErr2);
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
        ...tElement,
        index: tElement.index,
        id: tElement.id,
        type: tElement.type,
        function: { name: tElement.function.name, arguments: tElement.function.arguments }
      });
    }
  }
  return streamingView;
}

function stripTransientVisualObservationImages(messages) {
  if (!Array.isArray(messages)) return false;
  var strippedAny = false;
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    if (msg && msg.source === 'tool_visual_observation' && Array.isArray(msg.images) && msg.images.length > 0) {
      delete msg.images;
      msg.content = '[Visual screenshot inspection unavailable because the active model does not support image inputs; rely on DOM/text outputs.]';
      strippedAny = true;
    }
  }
  return strippedAny;
}

function formatCompactTokenCount(tokens) {
  var num = Number(tokens) || 0;
  if (num >= 1000000) return (num / 1000000).toFixed(2) + 'M';
  if (num >= 1000) return Math.round(num / 1000) + 'K';
  return String(Math.round(num));
}

function emitSafeLimitContextWarning(sendEvent, compactRes, fallbackLimit, modelName) {
  if (typeof sendEvent !== 'function' || !compactRes) return;
  var estTokens = Number(compactRes.estimatedTokens) || 0;
  var safeLimit = Number(compactRes.limitTokens) || Number(fallbackLimit) || 0;
  var labelModel = modelName || 'active model';
  sendEvent({
    type: 'context_warning',
    estimatedTokens: estTokens,
    limitTokens: safeLimit,
    model: modelName || '',
    message: 'Context tokens exceeded safe limit (' +
      (estTokens > 0 ? ('~' + formatCompactTokenCount(estTokens) + ' vs ' + formatCompactTokenCount(safeLimit) + ' safe limit') : (formatCompactTokenCount(safeLimit) + ' safe limit')) +
      ' on ' + labelModel + ') — no error from official provider; continuing without stopping.'
  });
}

export async function executeStreamingModelTurn(turnCtx) {
  var provider = turnCtx.provider;
  var config = turnCtx.config;
  var messages = turnCtx.messages;
  var activeToolDefinitions = turnCtx.activeToolDefinitions;
  var signal = turnCtx.signal;
  var iteration = turnCtx.iteration;
  var sessionId = turnCtx.sessionId;
  var sessionCtx = turnCtx.sessionCtx;
  var sendEvent = turnCtx.sendEvent;
  var sendHistoryUpdate = turnCtx.sendHistoryUpdate;
  var tokenManager = turnCtx.tokenManager;
  var effectivePrompt = turnCtx.effectivePrompt;
  var fullThinking = turnCtx.fullThinking;
  var fullContent = turnCtx.fullContent;
  var lastActualPromptTokens = turnCtx.lastActualPromptTokens;
  var lastRawPromptEstimate = turnCtx.lastRawPromptEstimate;
  var sessionUsage = turnCtx.sessionUsage;
  var handleStopRequest = turnCtx.handleStopRequest;

  var iterationStartInput = sessionUsage.prompt_tokens;
  var iterationStartOutput = sessionUsage.completion_tokens;
  var streamBuffer = '';
  var inThinkTag = false;
  var iterationThinking = '';
  var iterationContent = '';
  var toolCalls = [];
  var bufferedJsonContent = '';
  var isBufferingPotentialToolCall = false;
  var inlineToolMarkupState = {};
  var iterationThinkingKey = null;
  var currentPromptEstimate = 0;
  var currentOutputReservation = 0;
  var requestUsageStarted = false;
  var requestUsageFinalized = false;

  try {
    var chatSignal = (signal && signal.signal) ? signal.signal : signal;
    var reqBudgetInfo = te.resolveUnifiedCompactionBudget(config, Object.assign({
      observedReasoning: Boolean(fullThinking),
      learnedCap: (sessionCtx && sessionCtx.learnedContextCap) || 0
    }, (sessionCtx && sessionCtx.compactionSettings) || {}));
    config = reqBudgetInfo.configToSend;
    var modelInputLimit = reqBudgetInfo.modelInputLimit;
    currentOutputReservation = reqBudgetInfo.outputReservation;
    var availableInputBudget = Math.min(reqBudgetInfo.availableInputBudget, Math.max(1, modelInputLimit - currentOutputReservation));

    // Preserve untrimmed full history in UI mirror BEFORE LLM prompt compaction or eviction mutates messages
    if (sessionCtx && typeof sendHistoryUpdate === 'function') {
      sendHistoryUpdate();
    }

    // Auto-compact only at turn entry (iteration === 1, >=80%); active loop uses >=92% emergency projection only.
    if (iteration === 1) {
      var autoCompactRes = cb.tryAutoCompactInLoop(messages, activeToolDefinitions, availableInputBudget, sendEvent, sessionCtx, sessionId);
      if (autoCompactRes && (autoCompactRes.overSafeLimit || autoCompactRes.budgetImpossible)) {
        console.warn('[COMPACTION] Pre-send estimate exceeds safe limit (' + (autoCompactRes.estimatedTokens || 0) + ' > ' + (autoCompactRes.limitTokens || availableInputBudget) + '); sending compacted wire to official provider without blocking.');
        emitSafeLimitContextWarning(sendEvent, autoCompactRes, availableInputBudget, config && config.model);
      }
      if (autoCompactRes && autoCompactRes.compacted) {
        sendHistoryUpdate();
      }
    } else if (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages)) {
      var inLoopRes = cb.projectV2WireInLoop(messages, activeToolDefinitions, availableInputBudget, sessionCtx, sessionId);
      if (inLoopRes && (inLoopRes.overSafeLimit || inLoopRes.budgetImpossible)) {
        console.warn('[COMPACTION] In-loop estimate exceeds safe limit (' + (inLoopRes.estimatedTokens || 0) + ' > ' + (inLoopRes.limitTokens || availableInputBudget) + '); sending compacted wire to official provider without blocking.');
        emitSafeLimitContextWarning(sendEvent, inLoopRes, availableInputBudget, config && config.model);
      }
    }
    var preflightTrim = (sessionCtx && Array.isArray(sessionCtx.immutableUiMessages))
      ? { trimmed: false, evicted: false, estimatedTokens: te.estimatePromptTokens(messages, activeToolDefinitions) }
      : cb.autoTrimMessagesForContextLimit(messages, activeToolDefinitions, availableInputBudget);
    if (preflightTrim.evicted && sessionCtx) {
      sessionCtx.contextEvicted = true;
    }
    if (preflightTrim.trimmed) {
      sendHistoryUpdate();
    }

    var currentRawPromptEstimate = preflightTrim.estimatedTokens;
    var calMedianRatio = (sessionCtx && sessionCtx._usageCalibrationState && sessionCtx._usageCalibrationState.medianRatio) || 0;
    currentPromptEstimate = calMedianRatio > 0
      ? Math.max(1, Math.round(currentRawPromptEstimate * Math.min(1.15, Math.max(0.5, calMedianRatio))))
      : te.calibratePromptEstimate(currentRawPromptEstimate, lastActualPromptTokens, lastRawPromptEstimate);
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

    var outboundWireSerialized = '';
    try {
      outboundWireSerialized = JSON.stringify(messages);
    } catch (wireErr) {
      console.debug('[AGENT LOOP] Wire snapshot skipped:', wireErr ? wireErr.message : wireErr);
    }

    if (sessionCtx) sessionCtx.signatures = null;
    var stream = provider.chat(config, messages, activeToolDefinitions, { signal: chatSignal });
    async function consumeProviderStream(activeStream) {
      for await (var chunk of activeStream) {
        if (signal && (signal.stopped || signal.aborted)) {
          break;
        }
        if (sessionCtx && sessionCtx.journal) {
          // Never expose a provider delta to the UI before its journal write succeeds.
          sessionCtx.journal.record('chunk', { sessionId, iteration, chunk });
          await sessionCtx.journal.flush();
        }
        if (chunk.signature && sessionCtx) {
          if (!sessionCtx.signatures) sessionCtx.signatures = {};
          var block = chunk.blockIndex || 0;
          sessionCtx.signatures[block] = (sessionCtx.signatures[block] || '') + chunk.signature;
        }
        if (chunk.usage) {
          var usageUpdate = tokenManager.updateUsage(chunk.usage);
          if (usageUpdate) {
            sessionUsage = usageUpdate.sessionUsage;
            sessionUsage.context_limit = modelInputLimit;
            if (usageUpdate.currentUsage.prompt_tokens > 0 && currentRawPromptEstimate > 0) {
              var calOutcome = te.trackProviderUsageAndTruncation(sessionCtx, config, currentRawPromptEstimate, usageUpdate.currentUsage, outboundWireSerialized);
              if (!calOutcome || !calOutcome.isCacheHit) {
                lastActualPromptTokens = (calOutcome && calOutcome.effectiveTotalPromptTokens) || usageUpdate.currentUsage.prompt_tokens;
                lastRawPromptEstimate = currentRawPromptEstimate;
              }
            }
            if (sessionCtx) {
              sessionCtx.lastRequestContextTokens = (usageUpdate.currentUsage.prompt_tokens || 0) + (usageUpdate.currentUsage.completion_tokens || 0);
            }
            sendEvent({ type: 'usage', usage: usageUpdate.currentUsage, totalUsage: sessionUsage });
          }
        }
        if (chunk.thinking) {
          if (chunk.thinkingKey && !iterationThinkingKey) {
            iterationThinkingKey = chunk.thinkingKey;
          }
          iterationThinking += chunk.thinking;
          fullThinking += chunk.thinking;
          sendEvent({ message: { role: 'assistant', thinking: chunk.thinking, thinkingKey: chunk.thinkingKey || iterationThinkingKey || 'reasoning_content' } });
        }
        if (chunk.content) {
          var parsed = tp.processThinkTags(chunk.content, inThinkTag, streamBuffer);
          inThinkTag = parsed.inThinkTag;
          streamBuffer = parsed.buffer;
          if (parsed.thinking) {
            iterationThinking += parsed.thinking;
            fullThinking += parsed.thinking;
            sendEvent({ message: { role: 'assistant', thinking: parsed.thinking, thinkingKey: iterationThinkingKey || 'reasoning_content' } });
          }
          var inlineTextResult = tp.processInlineToolMarkupChunk(parsed.content, inlineToolMarkupState);
          parsed.content = inlineTextResult.content;
          if (parsed.content) {
            iterationContent += parsed.content;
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
          var streamingView = accumulateChunkToolCalls(chunk.tool_calls, toolCalls);
          sendEvent({ message: { role: 'assistant', tool_calls: streamingView } });
        }
      }
    }

    var overflowRetried = false;
    try {
      await consumeProviderStream(stream);
    } catch (streamErr) {
      var rawStreamMsg = String((streamErr && streamErr.message) || streamErr || '');
      var errLower = rawStreamMsg.toLowerCase();
      var isVisionReject = errLower.indexOf('image') !== -1 || errLower.indexOf('vision') !== -1 || errLower.indexOf('multimodal') !== -1 || errLower.indexOf('content') !== -1;
      if (isVisionReject && !iterationContent && !iterationThinking && toolCalls.length === 0 && stripTransientVisualObservationImages(messages)) {
        console.warn('[AGENT LOOP] Active model rejected visual screenshot input; retrying text-only turn.');
        stream = provider.chat(config, messages, activeToolDefinitions, { signal: chatSignal });
        await consumeProviderStream(stream);
      } else if (!overflowRetried && !iterationContent && !iterationThinking && toolCalls.length === 0) {
        var overflowRecovery = cb.tryCompactOnOverflow(messages, activeToolDefinitions, availableInputBudget, rawStreamMsg, sessionCtx, sessionId);
        if (overflowRecovery && overflowRecovery.compacted) {
          overflowRetried = true;
          console.warn('[COMPACTION] Recovered from context overflow; retrying once with compacted wire (' + overflowRecovery.estimatedTokens + ' tok).');
          stream = provider.chat(config, messages, activeToolDefinitions, { signal: chatSignal });
          await consumeProviderStream(stream);
        } else {
          throw streamErr;
        }
      } else {
        throw streamErr;
      }
    }

    var pendingInlineText = tp.finishInlineToolMarkup(inlineToolMarkupState);
    if (pendingInlineText) {
      iterationContent += pendingInlineText;
      if (isBufferingPotentialToolCall) {
        bufferedJsonContent += pendingInlineText;
      } else {
        sendEvent({ message: { role: 'assistant', content: pendingInlineText } });
      }
    }

    var requestOutputEstimate = Math.ceil((iterationContent.length + iterationThinking.length + streamBuffer.length) / 4);
    var completedRequestUsage = tokenManager.endRequest(currentPromptEstimate, requestOutputEstimate);
    requestUsageFinalized = true;
    sessionUsage = completedRequestUsage.sessionUsage;
    sessionUsage.context_limit = modelInputLimit;
    sendEvent({ type: 'usage', usage: completedRequestUsage.currentUsage, totalUsage: sessionUsage });
  } catch (err) {
    if (requestUsageStarted && !requestUsageFinalized) {
      var failedRequestOutputEstimate = Math.ceil((iterationContent.length + iterationThinking.length + streamBuffer.length) / 4);
      var failedRequestUsage = tokenManager.endRequest(currentPromptEstimate, failedRequestOutputEstimate);
      requestUsageFinalized = true;
      sessionUsage = failedRequestUsage.sessionUsage;
      sessionUsage.context_limit = te.getExtensionModelInputLimit(config && config.model, config);
      sendEvent({ type: 'usage', usage: failedRequestUsage.currentUsage, totalUsage: sessionUsage });
    }
    var errMsg = (err && err.message) ? err.message : String(err);
    var recoveredMedia = await ae.attemptMediaAutoRecovery(errMsg, provider, config, effectivePrompt, sessionId, sendEvent);
    if (recoveredMedia) {
      return { terminalResult: recoveredMedia };
    }
    if (signal && (signal.stopped || signal.aborted)) {
      console.log('[AGENT LOOP] Stop/abort caught in stream catch block');
      return { terminalResult: handleStopRequest(sessionId, sendEvent, fullContent, fullThinking) };
    }

    var estimatedTokens = currentPromptEstimate || te.estimatePromptTokens(messages, []);
    var parsedStreamLimit = te.parseContextLimitErrorTokens(err && err.message ? err.message : '');
    var effectiveErrorTokens = parsedStreamLimit.actualTokens > 0 ? parsedStreamLimit.actualTokens : estimatedTokens;
    var effectiveErrorLimit = parsedStreamLimit.limitTokens > 0 ? parsedStreamLimit.limitTokens : te.getExtensionModelInputLimit(config && config.model, config);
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
    var transparentErrMsg = ae.formatAgentApiError(err, config, effectiveErrorTokens, iteration);
    agentState.transitionWithTrace('failed', sessionId, executionTrace);
    events.emit('state_changed', { state: 'failed', sessionId: sessionId });
    events.emit('agent:' + EVENT_TYPES.AGENT_ERROR, { type: EVENT_TYPES.AGENT_ERROR, message: transparentErrMsg, sessionId: sessionId });
    try {
      err.message = transparentErrMsg;
    } catch (msgErr) {
      console.debug('[AGENT LOOP] Read-only error message left untouched:', msgErr ? msgErr.message : msgErr);
    }
    throw err;
  } finally {
    // Clear active runtime notices once this turn exits (after any internal overflow/vision retry completes or fails)
    if (sessionCtx && Array.isArray(sessionCtx.activeRuntimeNotices) && sessionCtx.activeRuntimeNotices.length > 0) {
      sessionCtx.activeRuntimeNotices = [];
    }
  }

  if (signal && (signal.stopped || signal.aborted)) {
    console.log('[AGENT LOOP] Stop requested after/during stream');
    return { terminalResult: handleStopRequest(sessionId, sendEvent, fullContent, fullThinking) };
  }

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

  if (!iterationContent && !iterationThinking && toolCalls.length === 0 &&
      (!inlineToolMarkupState.blocks || inlineToolMarkupState.blocks.length === 0) &&
      (!signal || (!signal.stopped && !signal.aborted))) {
    var emptyMsg = 'The model returned an empty response. It may have closed the connection prematurely or does not support tool calling.';
    agentState.transitionWithTrace('failed', sessionId, executionTrace);
    events.emit('state_changed', { state: 'failed', sessionId: sessionId });
    events.emit('agent:' + EVENT_TYPES.AGENT_ERROR, { type: EVENT_TYPES.AGENT_ERROR, message: emptyMsg, sessionId: sessionId });
    throw new Error(emptyMsg);
  }

  var completedToolCalls = [];
  if (inlineToolMarkupState.blocks && inlineToolMarkupState.blocks.length > 0) {
    if (toolCalls.length > 0) {
      throw new Error('Model returned both structured and inline tool calls in one response; no inline call was executed.');
    }
    for (var ib = 0; ib < inlineToolMarkupState.blocks.length; ib++) {
      var inlineCalls = tp.extractInceptionToolCalls(inlineToolMarkupState.blocks[ib], activeToolDefinitions, iteration);
      for (var ic = 0; ic < inlineCalls.length; ic++) {
        var inlineArgsRes = robustParseToolArguments(inlineCalls[ic].function.arguments, inlineCalls[ic].function.name);
        for (var iap = 0; iap < inlineArgsRes.argsList.length; iap++) {
          completedToolCalls.push({
            id: inlineCalls.length > 1 || inlineArgsRes.argsList.length > 1
              ? inlineCalls[ic].id + '_' + iap
              : inlineCalls[ic].id,
            type: 'function',
            function: {
              name: inlineCalls[ic].function.name,
              arguments: inlineArgsRes.argsList[iap]
            }
          });
        }
      }
    }
  }

  for (var tcIndex = 0; tcIndex < toolCalls.length; tcIndex++) {
    var t = toolCalls[tcIndex];
    if (!t) continue;
    var rawArgs = t.function && t.function.arguments;
    var parsedRes = robustParseToolArguments(rawArgs, t.function && t.function.name);
    for (var pIdx = 0; pIdx < parsedRes.argsList.length; pIdx++) {
      var callId = (parsedRes.argsList.length > 1) ? ((t.id || ('call_' + iteration + '_' + tcIndex)) + '_' + pIdx) : (t.id || ('call_' + iteration + '_' + tcIndex));
      completedToolCalls.push({
        ...t,
        providerCallId: t.id,
        originalArguments: rawArgs,
        id: callId,
        type: t.type,
        function: {
          name: t.function && t.function.name,
          arguments: parsedRes.argsList[pIdx]
        }
      });
    }
  }

  if (completedToolCalls.length === 0 && iterationContent) {
    var fallbackTools = tp.extractFallbackToolCalls(iterationContent, activeToolDefinitions, iteration);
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

  return {
    terminalResult: null,
    iterationContent: iterationContent,
    iterationThinking: iterationThinking,
    iterationThinkingKey: iterationThinkingKey,
    fullContent: fullContent,
    fullThinking: fullThinking,
    completedToolCalls: completedToolCalls,
    iterationStartInput: iterationStartInput,
    iterationStartOutput: iterationStartOutput,
    sessionUsage: sessionUsage,
    lastActualPromptTokens: lastActualPromptTokens,
    lastRawPromptEstimate: lastRawPromptEstimate
  };
}
