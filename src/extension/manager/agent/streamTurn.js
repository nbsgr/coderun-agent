import * as attachments from '../../providers/attachmentPolicy.js';
import * as crypto from 'node:crypto';
import * as tr from './taskRecord.js';
import * as inbox from '../chats/inbox.js';
import * as rb from './requestBreakdown.js';
import * as recall from '../../tools/history/attachmentRecall.js';
import * as capabilities from '../../providers/inputCapabilities.js';
import * as counter from '../../providers/countBaseTokens.js';
import * as uploads from '../../providers/attachmentUploads.js';
import * as limits from '../../tools/shared/toolArgumentLimits.js';
// streamTurn.js
// Streams one model response turn, parses think/tool_call chunks, tracks token usage, and recovers errors.
// Pure functions, traditional function declarations only.

import * as ac from './accumulateChunkToolCalls.js';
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
import * as pf from '../../providers/recovery/classifyProviderFailure.js';
import * as pc from '../../providers/recovery/projectContinuation.js';
import * as rc from './resolveProviderContinuation.js';
import * as cs from '../../repository/settings/configStore.js';

// ==========================================
// STREAMING MODEL TURN & RECOVERY
// ==========================================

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
  var bufferedBytes = 0;
  var isBufferingPotentialToolCall = false;
  var inlineToolMarkupState = {};
  var iterationThinkingKey = null;
  var currentPromptEstimate = 0;
  var currentOutputReservation = 0;
  var requestUsageStarted = false;
  var requestUsageFinalized = false;
  var release;
  var transport;
  var generationFailure;
  var switchProvider;
  function finishAttempt(status, outputEstimate) {
    if (!requestUsageStarted || requestUsageFinalized) return;
    var completed = tokenManager.endRequest(currentPromptEstimate, outputEstimate, status);
    requestUsageFinalized = true;
    sessionUsage = completed.sessionUsage;
    sessionUsage.context_limit = modelInputLimit;
    release?.(completed.currentUsage.context_tokens || currentPromptEstimate + outputEstimate, status === 'completed');
    release = null;
    sendEvent({ type: 'usage', provider: config.provider, model: config.model, requestId, status, requestComplete: true, usage: completed.currentUsage, totalUsage: sessionUsage });
  }

  try {
    var chatSignal = (signal && signal.signal) ? signal.signal : signal;
    var cooldown = rc.cooling(config);
    if (cooldown && cs.readFallbackPolicy()) {
      switchProvider = await rc.resolve(turnCtx, cooldown);
      if (switchProvider) return { switchProvider };
      throw new Error('Provider cooldown active. Retry in ' + Math.ceil(cooldown.delay / 1000) + 's or select another model.');
    }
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
    var outboundWireSerialized = '';
    var requestId;
    var countSource;
    async function beginAttempt(retry) {
      var budget = sessionCtx?.executionBudget;
      var child = sessionCtx?.agentIdentity?.agentType === 'subagent';
      release = budget?.acquire ? await budget.acquire(config, currentPromptEstimate, child, signal) : budget?.reserve(config, currentPromptEstimate, child);
      tokenManager.beginRequest();
      requestUsageStarted = true;
      requestUsageFinalized = false;
      sessionUsage = tokenManager.getSessionUsage();
      requestId = sessionId + '-' + attemptGroup + '-' + sessionUsage.requests;
      sessionUsage.context_limit = modelInputLimit;
      var estimatedContextUsage = getContextUsage(modelInputLimit, currentPromptEstimate, currentOutputReservation);
      sendEvent({
        type: 'context_estimate', provider: config.provider, requestId, countSource, approximate: retry || !measured || measured.approximate,
        context_tokens: estimatedContextUsage.requiredTokens,
        estimated_input_tokens: estimatedContextUsage.estimatedInput,
        breakdown: sessionCtx?.requestBreakdown,
        reserved_output_tokens: estimatedContextUsage.reservedOutput,
        input_budget: availableInputBudget,
        context_limit: modelInputLimit,
        requests: sessionUsage.requests,
        model: config.model || ''
      });
    }
    var attemptGroup = crypto.randomUUID();
    var measured;
    var projected;
    var rejectedHistory;
    var receivedOutput = false;
    var redirected = false;
    function projectHistory() {
      var history = attachments.projectHistory(messages, config, sessionCtx, rejectedHistory);
      history = tr.projectRequest(history, sessionCtx);
      return sessionCtx?.switchIteration ? pc.project(history, sessionCtx.switchIteration, sessionCtx.previousProviderMessages) : history;
    }
    async function* requestStream() {
      finishAttempt('retried', 0);
      generationFailure = null;
      projected = projectHistory();
      var wire = recall.append(await uploads.prepareMessages(config, projected, sessionCtx, chatSignal, tokenManager.countOperation), sessionCtx, config);
      currentRawPromptEstimate = te.estimatePromptTokens(recall.append(projected, sessionCtx, config), activeToolDefinitions);
      if (projected !== messages || requestUsageFinalized || sessionCtx?.recalled?.size) currentPromptEstimate = currentRawPromptEstimate;
      measured = null;
      if (config.countRequests && counter.canCountRequest(config) && (iteration === 1 || requestUsageFinalized || currentPromptEstimate >= availableInputBudget * 0.65 ||
          sessionCtx?.attachments?.length || sessionCtx?.images?.length || sessionCtx?.recalled?.size)) {
        measured = await counter.countRequest(config, wire, activeToolDefinitions, chatSignal, tokenManager.countOperation);
        if (measured && !measured.approximate && measured.total > availableInputBudget) {
          var recovery = cb.tryCompactOnOverflow(messages, activeToolDefinitions, availableInputBudget,
            'maximum context length is ' + modelInputLimit + ' tokens', sessionCtx, sessionId);
          if (recovery.compacted) {
            projected = projectHistory();
            wire = recall.append(await uploads.prepareMessages(config, projected, sessionCtx, chatSignal, tokenManager.countOperation), sessionCtx, config);
            currentRawPromptEstimate = te.estimatePromptTokens(recall.append(projected, sessionCtx, config), activeToolDefinitions);
            var recount = await counter.countRequest(config, wire, activeToolDefinitions, chatSignal, tokenManager.countOperation);
            measured = recount;
            currentPromptEstimate = te.estimatePromptTokens(wire, activeToolDefinitions);
          }
          if (measured?.total > availableInputBudget) {
            var over = new Error('Cannot fit prompt and required system context. Provider counted ' + measured.total +
              ' input tokens for a budget of ' + availableInputBudget + '. Reduce attachments or tools, or choose a larger model.');
            over.preflight = true;
            throw over;
          }
        }
      }
      if (measured) currentPromptEstimate = measured.total;
      if (sessionCtx) sessionCtx.requestBreakdown = rb.estimate(projected, activeToolDefinitions);
      countSource = measured?.source || 'Local estimate';
      if (chatSignal?.aborted || signal?.stopped) throw new Error('Request stopped');
      var sent = false;
      async function generationFetch(url, options) {
        if (sent) {
          finishAttempt('retried', 0);
          await beginAttempt(true);
        }
        sent = true;
        transport = null;
        var response = await fetch(url, options);
        if (response.status === 429) sessionCtx?.executionBudget?.throttle?.(config, pf.retryDelay(response.headers));
        if (!response.ok) transport = { status: response.status, delay: pf.retryDelay(response.headers) };
        return response;
      }
      // Context refresh, uploads and token counting can outlive a queue send.
      if (!receivedOutput && await inbox.pendingAfterWrites(sessionCtx?.instructionOwner, sessionCtx?.childInstructions)) {
        redirected = true;
        return;
      }
      await beginAttempt(false);
      try {
        outboundWireSerialized = JSON.stringify(wire).slice(0, 1024);
      } catch {
        outboundWireSerialized = '';
      }
      if (sessionCtx) sessionCtx.signatures = null;
      try {
        yield* provider.chat(config, wire, activeToolDefinitions, {
          signal: chatSignal, generationFetch, managedRetries: Boolean(cs.readFallbackPolicy())
        });
      } catch (failure) {
        if (receivedOutput || chatSignal?.aborted || signal?.stopped) throw failure;
        var kind = await publishSupport(wire, failure);
        if (kind) throw capabilities.attachmentError(config, kind);
        generationFailure = pf.classify(failure, transport);
        throw failure;
      }
      if (!chatSignal?.aborted && !signal?.stopped && (iterationContent || iterationThinking || streamBuffer || toolCalls.length)) await publishSupport(wire);
      sessionCtx?.recalled?.clear();
    }
    async function publishSupport(wire, error) {
      var result = capabilities.observe(config, wire, error);
      if (!result) return;
      if (result.saved) {
        try {
          await result.saved;
        } catch {
          console.warn('[INPUTS] Successful request could not be recorded');
          return;
        }
      }
      sendEvent({ type: 'inputSupport', provider: config.provider, model: config.model,
        apiType: config.apiType, failed: result.failed });
      return result?.failed;
    }
    var stream = requestStream();
    async function consumeProviderStream(activeStream) {
      for await (var chunk of activeStream) {
        if (signal && (signal.stopped || signal.aborted)) {
          break;
        }
        if (chunk.content || chunk.thinking || chunk.signature || chunk.tool_calls?.length) receivedOutput = true;
        var streamingView = chunk.tool_calls?.length ? ac.accumulateChunkToolCalls(chunk.tool_calls, toolCalls) : null;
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
            sendEvent({ type: 'usage', provider: config.provider, model: config.model, requestId, usage: usageUpdate.currentUsage, totalUsage: sessionUsage });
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
              bufferedBytes += Buffer.byteLength(parsed.content);
              limits.checkBytes(bufferedBytes, limits.maxTurnBytes);
              bufferedJsonContent += parsed.content;
            } else {
              sendEvent({ message: { role: 'assistant', content: parsed.content } });
            }
          }
        }
        if (streamingView) {
          sendEvent({ message: { role: 'assistant', tool_calls: streamingView } });
        }
      }
    }

    var overflowRetried = false;
    try {
      await consumeProviderStream(stream);
    } catch (streamErr) {
      if (streamErr?.preflight || !requestUsageStarted || requestUsageFinalized) throw streamErr;
      var rawStreamMsg = String((streamErr && streamErr.message) || streamErr || '');
      if (streamErr?.attachmentRejected) {
        if (!streamErr.rejectedKind || chatSignal?.aborted || signal?.stopped || iterationContent || iterationThinking ||
            streamBuffer || bufferedBytes || toolCalls.length ||
            attachments.projectHistory(projected, config, sessionCtx, streamErr.rejectedKind) === projected) throw streamErr;
        rejectedHistory = streamErr.rejectedKind;
        sendEvent({ type: 'status', message: 'This model rejected earlier attachments. Retrying without unsupported inputs. The original chat is preserved.' });
        stream = requestStream();
        await consumeProviderStream(stream);
      } else if (!overflowRetried && !receivedOutput && !iterationContent && !iterationThinking && toolCalls.length === 0) {
        var overflowRecovery = cb.tryCompactOnOverflow(messages, activeToolDefinitions, availableInputBudget, rawStreamMsg, sessionCtx, sessionId);
        if (overflowRecovery && overflowRecovery.compacted) {
          overflowRetried = true;
          console.warn('[COMPACTION] Recovered from context overflow; retrying once with compacted wire (' + overflowRecovery.estimatedTokens + ' tok).');
          stream = requestStream();
          await consumeProviderStream(stream);
        } else {
          throw streamErr;
        }
      } else {
        throw streamErr;
      }
    }

    if (redirected) return { redirected: true };
    var pendingInlineText = tp.finishInlineToolMarkup(inlineToolMarkupState);
    if (pendingInlineText) {
      iterationContent += pendingInlineText;
      if (isBufferingPotentialToolCall) {
        bufferedBytes += Buffer.byteLength(pendingInlineText);
        limits.checkBytes(bufferedBytes, limits.maxTurnBytes);
        bufferedJsonContent += pendingInlineText;
      } else {
        sendEvent({ message: { role: 'assistant', content: pendingInlineText } });
      }
    }

    var requestOutputEstimate = Math.ceil((iterationContent.length + iterationThinking.length + streamBuffer.length +
      (toolCalls.length ? JSON.stringify(toolCalls).length : 0)) / 4);
    var cancelled = signal?.stopped || signal?.aborted || chatSignal?.aborted;
    var empty = !requestOutputEstimate && !inlineToolMarkupState.blocks?.length;
    finishAttempt(cancelled ? 'interrupted' : empty ? 'failed' : 'completed', requestOutputEstimate);
  } catch (err) {
    var partial = iterationContent || iterationThinking || streamBuffer || toolCalls.length;
    finishAttempt(partial || signal?.stopped || signal?.aborted ? 'interrupted' : 'failed', 0);
    if (err?.code === 'TASK_LIMIT') return { limitReason: err.message };
    if (!partial && !receivedOutput && generationFailure) {
      switchProvider = await rc.resolve(turnCtx, generationFailure);
      if (switchProvider) return { switchProvider };
    }
    var errMsg = (err && err.message) ? err.message : String(err);
    var recoveredMedia = err?.attachmentRejected || signal?.stopped || signal?.aborted ? null : await ae.attemptMediaAutoRecovery(errMsg, provider, config, effectivePrompt, sessionId, sendEvent, signal, turnCtx);
    if (recoveredMedia) {
      return { terminalResult: recoveredMedia };
    }
    if (signal && (signal.stopped || signal.aborted)) {
      console.log('[AGENT LOOP] Stop/abort caught in stream catch block');
      return { terminalResult: handleStopRequest(sessionId, sendEvent, fullContent, fullThinking) };
    }

    var estimatedTokens = currentPromptEstimate || te.estimatePromptTokens(messages, []);
    sessionUsage = tokenManager.getSessionUsage();
    var parsedStreamLimit = te.parseContextLimitErrorTokens(err && err.message ? err.message : '');
    var effectiveErrorTokens = parsedStreamLimit.actualTokens > 0 ? parsedStreamLimit.actualTokens : estimatedTokens;
    var effectiveErrorLimit = parsedStreamLimit.limitTokens > 0 ? parsedStreamLimit.limitTokens : te.getExtensionModelInputLimit(config && config.model, config);
    if (effectiveErrorTokens > 0 || (sessionUsage && sessionUsage.requests > 0)) {
      sendEvent({
        type: 'context_estimate', provider: config.provider,
        failed: true, count_calls: sessionUsage.count_calls, upload_calls: sessionUsage.upload_calls,
        context_tokens: effectiveErrorTokens + currentOutputReservation,
        estimated_input_tokens: effectiveErrorTokens,
        reserved_output_tokens: currentOutputReservation,
        context_limit: effectiveErrorLimit,
        requests: (sessionUsage && sessionUsage.requests) || 0,
        model: (config && config.model) || ''
      });
    }
    var transparentErrMsg = err?.attachmentRejected ? err.message : ae.formatAgentApiError(err, config, effectiveErrorTokens, iteration);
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
    release?.(undefined, false);
    // Clear active runtime notices once this turn exits (after any internal overflow/vision retry completes or fails)
    if (!redirected && !switchProvider && sessionCtx && Array.isArray(sessionCtx.activeRuntimeNotices) && sessionCtx.activeRuntimeNotices.length > 0) {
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
        bufferedBytes += Buffer.byteLength(streamBuffer);
        limits.checkBytes(bufferedBytes, limits.maxTurnBytes);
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
          if (completedToolCalls.length >= limits.maxCalls) throw new RangeError('Too many tool calls');
          completedToolCalls.push({
            providerCallId: inlineCalls[ic].id,
            originalArguments: inlineCalls[ic].function.arguments,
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
      if (completedToolCalls.length >= limits.maxCalls) throw new RangeError('Too many tool calls');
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
          if (completedToolCalls.length >= limits.maxCalls) throw new RangeError('Too many tool calls');
          completedToolCalls.push({
            providerCallId: fbT.id,
            originalArguments: fbT.function.arguments,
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

  // Retain the live interpretation separately from raw deltas for provider-specific tool markup.
  if (sessionCtx?.journal) {
    function extractFallbackName(request) {
      return request.function.name;
    }
    var childIteration = sessionCtx.agentIdentity?.agentType === 'subagent';
    sessionCtx.journal.record(childIteration ? 'child_iteration' : 'parent_iteration', {
      sessionId, iteration, content: iterationContent, thinking: iterationThinking, thinkingKey: iterationThinkingKey,
      fallbackCalls: fallbackTools?.toolCalls?.map(extractFallbackName)
    });
    await sessionCtx.journal.flush();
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
