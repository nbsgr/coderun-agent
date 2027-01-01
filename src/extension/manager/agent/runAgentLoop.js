import * as wm from './workModes.js';
import * as we from './workspaceEvidence.js';
import * as sb from '../subagents/sharedExecutionBudget.js';
import * as mp from '../../agents/prompt/modelProfile.js';
import * as tr from './taskRecord.js';
import * as eo from './executionOutcome.js';
import * as sg from './summaryGroundingService.js';
import * as hd from '../hooks/hookDispatcher.js';
import * as hk from '../../repository/hooks/hookStore.js';
import * as progress from './compactionProgress.js';
// runAgentLoop.js
// Orchestrates startup context, direct media generation, stop/pause checks, and main Think-Plan-Act-Verify loop.
// Pure functions, traditional function declarations only.

import * as inbox from '../chats/inbox.js';
import * as selection from '../../tools/registry/selectTools.js';
import * as uploads from '../../providers/attachmentUploads.js';
import { MAX_ITERATIONS, EVENT_TYPES } from '../../agents/config/constants.js';
import { buildMessages } from '../../agents/prompt/promptBuilder.js';
import { createProvider } from '../../providers/providerManager.js';
import { getDefinitions } from '../../tools/toolDefinitions.js';
import * as modes from '../../tools/permissionModes.js';
import { requestPermission } from '../../tools/permissions.js';
import * as terminalManager from '../../tools/terminalManager.js';
import * as events from '../../agents/state/events.js';
import * as agentState from '../../agents/state/agentState.js';
import * as runtime from '../../agents/state/runtime.js';
import * as executionTrace from '../../execution/executionTrace.js';
import { chatModelError, extractModelModality } from '../../providers/modelClassifier.js';
import { createTokenManager } from '../../agents/state/tokenManager.js';
import * as contextEngine from '../../agents/prompt/contextEngine.js';
import * as mediaRuntime from '../../agents/orchestration/mediaRuntime.js';
import * as delegationEngine from '../../agents/subagents/delegationEngine.js';
import * as appConfig from '../../agents/config/config.js';
import * as diffManager from '../../tools/diffManager.js';
import * as te from './tokenEstimator.js';
import * as hs from './historySync.js';
import * as uh from './uiHistoryMirrorService.js';
import * as st from './streamTurn.js';
import * as eb from './executeToolBatch.js';
import * as rc from './reviewAndComplete.js';
import * as thu from '../terminal/terminalHistoryUpdater.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';

// ==========================================
// MAIN AGENT EXECUTION LOOP ORCHESTRATOR
// ==========================================

function noop() {}

export async function resolveDiff(id, accepted, sessionId, workspace) {
  return await diffManager.resolveDiff(id, accepted, sessionId, workspace);
}

function handleStopRequest(sessionId, sendEvent, fullContent, fullThinking) {
  var currentState = agentState.getState(sessionId);
  if (agentState.isTerminal(sessionId)) {
    return {
      content: fullContent,
      thinking: fullThinking,
      done: currentState === 'completed',
      stopped: currentState === 'stopped' || currentState === 'cancelled'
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

function recordIterationLlmTrace(sessionId, traceStepIndex, config, messages, promptText, completedToolCalls, iterationThinking, iterationContent, fullThinking, sessionUsage, startIn, startOut, sendEvent) {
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
    var updatedLlmTrace = executionTrace.recordLLMCall(sessionId, traceStepIndex, {
      model: config.model,
      provider: config.provider,
      messages: {
        system: sysMsg ? 'System instructions (' + Math.round(sysMsg.length / 4) + ' tokens)' : '',
        user: promptText,
        toolResults: toolResMsg ? toolResMsg.trim() : null
      },
      thinking: iterationThinking || '',
      content: iterationContent || '',
      decision: decisionText,
      tokens: {
        input: (sessionUsage.prompt_tokens - startIn) || Math.round(JSON.stringify(messages).length / 4),
        output: (sessionUsage.completion_tokens - startOut) || Math.round(((iterationContent || '').length + (iterationThinking || '').length) / 4)
      },
      durationMs: 0
    });
    if (updatedLlmTrace) {
      sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: updatedLlmTrace });
    }
  } catch (traceErr) {
    console.debug('[AGENT LOOP] LLM trace record skipped:', traceErr ? traceErr.message : traceErr);
  }
}

export async function runAgentLoop(userPrompt, config, options) {
  var rawWs = options.workspace || '';
  var workspace = typeof rawWs === 'string' ? rawWs : (rawWs && (rawWs.fsPath || rawWs.workspace || rawWs.path || '')) || '';
  var history = options.history || [];
  var sessionId = options.sessionId || (history.length > 0 ? String(history[0].session_id || '') : '') || ('session_' + Date.now());
  var child = options.agentIdentity?.agentType === 'subagent';
  var ctx = { workspace, sessionId, planning: wm.planning(sessionId), signal: options.signal, sendEvent: options.sendEvent, agentName: options.agentIdentity?.name,
    agentId: options.agentIdentity?.agentId, rootSessionId: options.agentIdentity?.rootSessionId || options.rootSessionId || sessionId };
  try {
    var result = await runTurn(userPrompt, config, options, ctx, history);
    if (result?.stopped || signalStopped(ctx)) await hd.cancel(ctx);
    else if (!result?.done && !result?.maxReached) await hd.terminal(child ? 'onSubagentError' : 'onAgentError', ctx);
    else if (!child && result?.done) {
      // Host turns publish workflow changes only after their transcript is durable.
      if (result.planDraft && !options.journal) wm.draft(sessionId, result.planDraft);
      var pending = wm.pendingPlan(sessionId);
      var completedPlan = result.completionEvidence?.planComplete === true && pending && pending.revision === result.completionEvidence.approvedRevision
        ? (options.journal ? pending : wm.complete(sessionId, pending.revision)) : undefined;
      if (completedPlan) result.completedPlan = completedPlan;
    }
    return result;
  } catch (error) {
    if (signalStopped(ctx)) await hd.cancel(ctx);
    else await hd.terminal(child ? 'onSubagentError' : 'onAgentError', ctx);
    throw error;
  } finally {
    if (!child && !modes.isModeLocked(sessionId)) hk.reset(sessionId);
  }
}

function signalStopped(ctx) {
  return ctx.signal?.aborted || ctx.signal?.stopped || ctx.signal?.signal?.aborted;
}

async function runTurn(userPrompt, config, options, hookContext, history) {
  var { workspace, sessionId } = hookContext;
  var isContinuation = options.isContinuation === true || (!options.promptId && userPrompt === 'Continue');

  var effectivePrompt = userPrompt || '';
  if (!effectivePrompt && history && history.length) {
    for (var hi = history.length - 1; hi >= 0; hi--) {
      if (history[hi].role === 'user' && !history[hi].isSystemFeedback &&
          !['notice', 'checkpoint'].includes(history[hi].kind) && history[hi].content) {
        effectivePrompt = history[hi].content;
        break;
      }
    }
  }
  if (!effectivePrompt) {
    try {
      effectivePrompt = runtime.getGoal(sessionId) || 'Continue';
    } catch (goalErr) {
      console.debug('[AGENT LOOP] Goal fallback used:', goalErr ? goalErr.message : goalErr);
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

  var isManagedSubagent = Boolean(agentIdentity && agentIdentity.agentType === 'subagent');
  var hasPriorHistory = Array.isArray(history) && history.length > 0;
  if (isContinuation || isManagedSubagent || hasPriorHistory) {
    if (!runtime.getGoal(sessionId)) runtime.setGoal(effectivePrompt, sessionId);
  } else {
    runtime.initSession(userPrompt, sessionId);
  }
  runtime.initAgentIdentity(agentIdentity, sessionId);

  var sendEventCallback = options.sendEvent || noop;
  function sendEvent(evt) {
    if (evt && typeof evt === 'object') {
      if (!evt.sessionId) evt.sessionId = sessionId;
      if (!evt.agentId) evt.agentId = agentIdentity.agentId;
      if (!evt.agentType) evt.agentType = agentIdentity.agentType;
      if (evt.parentAgentId === undefined) evt.parentAgentId = agentIdentity.parentAgentId || null;
      if (evt.parentSessionId === undefined) evt.parentSessionId = agentIdentity.parentSessionId || null;
      if (!evt.rootSessionId) evt.rootSessionId = agentIdentity.rootSessionId || sessionId;
    }
    emitAndForwardEvent(sendEventCallback, evt);
  }

  var askPermission = options.askPermission || requestPermission;
  var signal = options.signal || null;
  var pauseSignal = options.pauseSignal || null;
  var maxIterations = config.maxIterations || MAX_ITERATIONS;
  var childGraceLimit = maxIterations + 2;
  var provider = createProvider(config);
  var selectedModality = extractModelModality(config.model);
  var directMedia = selectedModality === 'image' || selectedModality === 'video';

  if (directMedia && wm.planning(sessionId)) throw new Error('Plan requires a chat model. Switch to Act to generate media.');
  hookContext.sendEvent = sendEvent;
  var startupCtx = await contextEngine.gatherStartupContext(
    effectivePrompt, userPrompt, workspace, sessionId,
    isContinuation, config, agentIdentity, options.images || [], sendEvent,
    { history: history, signal: signal }
  );
  if (signal?.stopped || signal?.aborted) return handleStopRequest(sessionId, sendEvent, '', '');
  var liveStartupCfg = appConfig.getConfig();
  var initialEnableTts = config.enableTts !== undefined ? config.enableTts : (liveStartupCfg.enableTts !== false);
  if (config.enableTts === undefined) config.enableTts = initialEnableTts;
  if (config.ttsRate === undefined) config.ttsRate = liveStartupCfg.ttsRate || 1.0;
  if (config.ttsVoice === undefined) config.ttsVoice = liveStartupCfg.ttsVoice || '';

  // Compute initial tool schemas BEFORE buildMessages so startup budget includes toolSchemaTokens (Bug 1)
  var initialToolDefinitions = directMedia || (config && config.enableTools === false)
    ? []
    : getDefinitions({
        agentType: (agentIdentity ? agentIdentity.agentType : 'root'),
        modelModality: extractModelModality(config && config.model),
        enableTts: Boolean(initialEnableTts)
      });
  initialToolDefinitions = modes.visibleTools(sessionId, initialToolDefinitions);
  config.toolLoading ||= liveStartupCfg.toolLoading;
  for (var option of ['agentProfile', 'resourcePreset', 'taskTimeLimitSeconds', 'requestBudget', 'tokenBudget', 'providerConcurrency']) {
    config[option] ??= liveStartupCfg[option];
  }
  config.workingCeiling ||= liveStartupCfg.workingCeiling;
  config.tokenSaver ??= liveStartupCfg.tokenSaver;
  mp.configure(config);
  initialToolDefinitions = selection.select(config, initialToolDefinitions, userPrompt);
  var initialToolSchemaTokens = initialToolDefinitions.length > 0
    ? te.estimatePromptTokens([], initialToolDefinitions) - te.estimatePromptTokens([], [])
    : 0;

  var initialV2Record = options.v2CompactionRecord || null;
  var activeCompactionEngine = options.compactionEngine || 'unified';
  var compactionSettings = options.compactionSettings || {};
  var latestV2Projection = null;

  // Media receives its own prompt and syncs new results into the original
  // transcript. Do not project or compact it using a chat model token budget.
  var startupProgress = progress.createProgress(sessionId, isManagedSubagent ? null : sendEvent);
  function startupFailed(error) {
    startupProgress.finish();
    throw error;
  }
  var messages = directMedia ? [] : await buildMessages(userPrompt, {
    compactionProgress: startupProgress,
    workspace: workspace,
    history: history,
    isContinuation: Boolean(isContinuation),
    compactCheckpoint: options.compactCheckpoint || null,
    v2CompactionRecord: initialV2Record,
    compactionEngine: activeCompactionEngine,
    workingCeiling: compactionSettings.workingCeiling,
    tokenSaver: compactionSettings.tokenSaver,
    toolSchemaTokens: initialToolSchemaTokens,
    toolCount: initialToolDefinitions.length,
    providerConfig: config,
    knowledge: startupCtx.knowledge,
    images: options.images || [],
    attachments: options.attachments,
    model: config.model,
    provider: config.provider,
    mcpContext: startupCtx.mcpCtx,
    enableTts: initialEnableTts,
    agentIdentity: agentIdentity,
    agentType: agentIdentity.agentType,
    shellName: terminalManager.getShellName(sessionId),
    platformName: terminalManager.getPlatformName(),
    onV2Projection: function onV2ProjCapture(res) { latestV2Projection = res; }
  }).catch(startupFailed);

  if (messages[0]?.role === 'system') messages[0].content += wm.prompt(sessionId, isContinuation) + modes.permissionPrompt(sessionId);
  var initialLength = messages.length;
  var initialOriginalGoal = effectivePrompt;
  for (var ogi = 0; ogi < history.length; ogi++) {
    var hMsg = history[ogi];
    if (hMsg && hMsg.role === 'user' && typeof hMsg.content === 'string' && hMsg.content.trim()) {
      var hText = typeof hMsg._originalUserContent === 'string' ? hMsg._originalUserContent.trim() : hMsg.content.trim();
      if (hText && !hMsg.isSystemFeedback && hMsg.kind !== 'notice' && hMsg.kind !== 'checkpoint') {
        initialOriginalGoal = hText;
        break;
      }
    }
  }
  var sessionCtx = {
    approvedRevision: wm.pendingPlan(sessionId)?.revision,
    approvedObjective: wm.pendingPlan(sessionId)?.text,
    executionBudget: options.executionBudget || sb.create(config),
    plan: null,
    originalGoal: initialOriginalGoal,
    journal: options.journal,
    currentUserPrompt: userPrompt || '',
    isContinuation: Boolean(isContinuation),
    compactCheckpoint: options.compactCheckpoint || null,
    compactionEngine: activeCompactionEngine,
    compactionSettings: compactionSettings,
    v2CompactionRecord: (latestV2Projection && latestV2Projection.nextRecord) ? latestV2Projection.nextRecord : initialV2Record,
    _wireIdToOrigId: (latestV2Projection && latestV2Projection.origByWireId) ? latestV2Projection.origByWireId : null,
    projectedMessages: latestV2Projection ? new WeakSet(messages) : null,
    contextCompacted: Boolean(latestV2Projection && latestV2Projection.status !== 'below_trigger'),
    extensionContext: options.extensionContext || null,
    _isTailHydratedHistory: Boolean(options.historyTailHydrated),
    _hostSeqState: { _nextSeq: options.nextHistorySeq || 1 },
    flushLiveArchiveAndPrune: typeof options.flushLiveArchiveAndPrune === 'function' ? options.flushLiveArchiveAndPrune : null,
    systemPromptMessage: (messages && messages[0] && messages[0].role === 'system') ? messages[0] : null,
    config: config,
    agentIdentity: agentIdentity,
    agentRunner: options.agentRunner || null,
    images: options.images || [],
    attachments: options.attachments || [],
    shareAttachments: options.shareAttachments === true,
    uploadAttachments: options.uploadAttachments === true,
    compactionEvent: isManagedSubagent ? null : sendEvent,
    loadedTools: new Set(),
    recalled: new Map(),
    failedMutations: [],
    rootSessionId: options.rootSessionId || (agentIdentity && agentIdentity.rootSessionId) || (agentIdentity && agentIdentity.parentSessionId) || sessionId
  };
  tr.restore(sessionCtx, history);
  await we.restore(sessionCtx, workspace);
  if (latestV2Projection && latestV2Projection.nextRecord && sessionCtx.extensionContext && sessionId) {
    ccs.saveCompactionCheckpoint(sessionCtx.extensionContext, sessionId, ccs.scoped(latestV2Projection.nextRecord, config)).catch(function onV2SaveErr(cpErr) {
      console.warn('[COMPACTION] Failed persisting external v2 checkpoint:', cpErr ? cpErr.message : cpErr);
    }).finally(startupProgress.finish);
  } else startupProgress.finish();
  var startupMetrics = latestV2Projection?.metrics;
  if (!isManagedSubagent && startupProgress.started() && latestV2Projection?.nextRecord && startupMetrics?.afterTokens < startupMetrics?.beforeTokens &&
      latestV2Projection.status !== 'budget_impossible' && latestV2Projection.status !== 'below_trigger') {
    var checkpoint = latestV2Projection.nextRecord;
    sendEvent({
      type: 'compactCheckpoint', conversationId: sessionId, auto: true,
      checkpoint: { isV2: true, id: 'v2_cp', frontiers: checkpoint.frontiers,
        stepFoldUpToSeq: checkpoint.stepFoldUpToSeq, metrics: startupMetrics }
    });
  }
  uh.seedImmutableUiHistory(sessionCtx, history);
  if (userPrompt && !isContinuation) {
    uh.ensureTurnUserPromptInMirror(sessionCtx, userPrompt, {
      msgId: options.promptId,
      model: config && config.model,
      provider: config && config.provider,
      images: options.images || [],
      attachments: options.attachments
    });
  }
  sessionCtx.instructionOwner = isManagedSubagent ? agentIdentity.rootSessionId || sessionId : sessionId;
  sessionCtx.childInstructions = isManagedSubagent ? new Set() : null;
  async function steer() {
    var additions = await inbox.take(sessionCtx.instructionOwner, sessionCtx.childInstructions);
    for (var entry of additions) {
      var correction = { role: 'user', kind: 'user', content: entry.text, msgId: entry.id };
      if (isManagedSubagent) correction.content = 'Parent correction. Apply only within your assigned task and permissions. ' + entry.text;
      else sendEvent({ type: 'steering_received', correction: { ...correction, isSteering: true } });
      messages.push(correction);
      var mirrored = uh.ensureTurnUserPromptInMirror(sessionCtx, entry.text, correction);
      if (mirrored) mirrored.isSteering = true;
      userPrompt = (userPrompt || effectivePrompt) + '\nLatest correction: ' + entry.text;
      effectivePrompt = userPrompt;
      sessionCtx.currentUserPrompt = userPrompt;
      sessionCtx.declinedEdits?.clear();
      if (sessionCtx.resumeObjective) sessionCtx.resumeObjective = userPrompt;
      sessionCtx.stallCount = 0;
    }
    if (additions.length) sendHistoryUpdate();
    return additions.length;
  }
  function sendHistoryUpdate() {
    hs.forwardHistoryUpdate(messages, initialLength, sendEvent, sessionCtx, config);
  }
  if (typeof terminalManager.getSession === 'function') {
    var liveTermSession = terminalManager.getSession(sessionId);
    if (liveTermSession) {
      liveTermSession.onTerminalExitCallback = function onSessionTerminalExit(exitUpdate) {
        if (thu.reconcileTerminalMessageStatus(sessionCtx, exitUpdate)) {
          sendHistoryUpdate();
        }
      };
    }
  }
  var baseStepOffset = (isContinuation && startupCtx.activeTrace && startupCtx.activeTrace.steps) ? startupCtx.activeTrace.steps.length : 0;

  var iteration = 0;
  var loopExitReason = 'max_iterations';
  var fullThinking = '';
  var fullContent = '';
  var tokenManager = createTokenManager();
  var sessionUsage = tokenManager.getSessionUsage();
  var lastActualPromptTokens = 0;
  var lastRawPromptEstimate = 0;
  var pendingSyncSubagents = [];

  // Note: mediaRuntime.handleDirectGeneration handles messages.push(assistantMediaMsg); and sendHistoryUpdate();

  var mediaStarted = false;
  sessionCtx.hookContext = hookContext;
  try {
    var modelError = chatModelError(config.model, selectedModality);
    if (modelError) throw new Error(modelError);
    if (isManagedSubagent) await hd.dispatch('beforeSubagentStart', hookContext);
    else {
      await hd.dispatch('beforeActStart', hookContext);
      await hd.dispatch('beforeAgentStart', hookContext);
    }
    if (selectedModality === 'image') {
      console.log('[AGENT LOOP] Direct Image Generation triggered for model: ' + config.model);
    } else if (selectedModality === 'video') {
      console.log('[AGENT LOOP] Direct Video Generation triggered for model: ' + config.model);
    }
    if (signal?.stopped || signal?.aborted) return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
    // Direct generation bypasses the chat loop's transition out of the previous turn.
    if (directMedia) {
      agentState.transitionWithTrace('thinking', sessionId, executionTrace);
      mediaStarted = true;
    }
    var directMediaResult = await mediaRuntime.handleDirectGeneration(
      selectedModality, provider, config, effectivePrompt,
      sessionId, agentIdentity, sendEvent, messages, sendHistoryUpdate, { signal, history, hookContext, promptId: options.promptId }
    );
    if (directMediaResult) loopExitReason = directMediaResult.stopped ? 'stopped' : 'completed';
    if (directMediaResult?.stopped) return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
    if (directMediaResult) return directMediaResult;

    while (iteration < maxIterations && !(sessionCtx.stallCount >= 2)) {
      if (signal && (signal.stopped || signal.aborted)) {
        loopExitReason = 'stopped';
        return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
      }

      while (pauseSignal && pauseSignal.paused) {
        if (agentState.getState(sessionId) !== 'paused') {
          agentState.transitionWithTrace('paused', sessionId, executionTrace);
          events.emit('state_changed', { state: 'paused', sessionId: sessionId });
          sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'paused', sessionId: sessionId, iteration: iteration });
        }
        await pauseSignal.resumePromise;
        if (signal && (signal.stopped || signal.aborted)) {
          loopExitReason = 'stopped';
          return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
        }
      }

      iteration++;
      sessionCtx.iteration = iteration;
      sendEvent({ type: EVENT_TYPES.AGENT_ITERATION, iteration: iteration, model: (config && config.model) || '' });
      agentState.transitionWithTrace('thinking', sessionId, executionTrace);
      events.emit('state_changed', { state: 'thinking', sessionId: sessionId });

      if (await steer()) {
        fullContent = '';
        fullThinking = '';
      }
      await contextEngine.refreshIterationContext(messages, 'thinking', sessionCtx, sessionId, workspace);
      if (signal?.stopped || signal?.aborted) return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
      sendEvent({
        type: EVENT_TYPES.AGENT_STATUS,
        status: 'calling_api',
        model: (config && config.model) || '',
        provider: (config && config.provider) || '',
        sessionId: sessionId,
        iteration: iteration
      });

      var iterCfg = appConfig.getConfig();
      var iterEnableTts = iterCfg && iterCfg.enableTts !== undefined ? iterCfg.enableTts : (config && config.enableTts !== false);
      if (config) {
        config.enableTts = iterEnableTts;
        config.ttsRate = (iterCfg && iterCfg.ttsRate) || config.ttsRate || 1.0;
        config.ttsVoice = (iterCfg && iterCfg.ttsVoice !== undefined) ? iterCfg.ttsVoice : (config.ttsVoice || '');
      }
      var activeToolDefinitions = (config && config.enableTools === false)
        ? []
        : getDefinitions({ agentType: (agentIdentity ? agentIdentity.agentType : 'root'), modelModality: extractModelModality(config && config.model), enableTts: Boolean(iterEnableTts) });

      activeToolDefinitions = modes.visibleTools(sessionId, activeToolDefinitions);
      activeToolDefinitions = selection.select(config, activeToolDefinitions, userPrompt, sessionCtx.loadedTools, messages, lastActualPromptTokens, lastRawPromptEstimate);
      var turnOutcome = await st.executeStreamingModelTurn({
        provider: provider,
        config: config,
        messages: messages,
        activeToolDefinitions: activeToolDefinitions,
        signal: signal,
        iteration: iteration,
        sessionId: sessionId,
        sessionCtx: sessionCtx,
        sendEvent: sendEvent,
        sendHistoryUpdate: sendHistoryUpdate,
        tokenManager: tokenManager,
        effectivePrompt: effectivePrompt,
        fullThinking: fullThinking,
        fullContent: fullContent,
        lastActualPromptTokens: lastActualPromptTokens,
        lastRawPromptEstimate: lastRawPromptEstimate,
        sessionUsage: sessionUsage,
        handleStopRequest: handleStopRequest
      });

      if (turnOutcome.redirected) {
        iteration--;
        continue;
      }
      if (turnOutcome.limitReason) {
        sessionCtx.limitReason = turnOutcome.limitReason;
        break;
      }
      if (turnOutcome.switchProvider) {
        config = turnOutcome.switchProvider.config;
        mp.configure(config);
        provider = turnOutcome.switchProvider.provider;
        sessionCtx.config = config;
        sessionUsage = tokenManager.getSessionUsage();
        lastActualPromptTokens = 0;
        lastRawPromptEstimate = 0;
        iteration--;
        continue;
      }
      if (turnOutcome.terminalResult) {
        loopExitReason = agentState.getState(sessionId);
        return turnOutcome.terminalResult;
      }

      fullContent = turnOutcome.fullContent;
      fullThinking = turnOutcome.fullThinking;
      sessionUsage = turnOutcome.sessionUsage;
      lastActualPromptTokens = turnOutcome.lastActualPromptTokens;
      lastRawPromptEstimate = turnOutcome.lastRawPromptEstimate;

      var traceStepIndex = baseStepOffset + iteration;
      recordIterationLlmTrace(
        sessionId, traceStepIndex, config, messages, userPrompt || effectivePrompt,
        turnOutcome.completedToolCalls, turnOutcome.iterationThinking, turnOutcome.iterationContent,
        fullThinking, sessionUsage, turnOutcome.iterationStartInput, turnOutcome.iterationStartOutput, sendEvent
      );

      if (turnOutcome.completedToolCalls.length === 0) {
        // Preserve the provider turn before inserting synthetic child responses.
        if (pendingSyncSubagents.length && (turnOutcome.iterationContent || turnOutcome.iterationThinking || sessionCtx.signatures)) {
          messages.push({
            role: 'assistant', iteration, content: turnOutcome.iterationContent || '',
            thinking: turnOutcome.iterationThinking || '', thinkingKey: turnOutcome.iterationThinkingKey,
            signatures: sessionCtx.signatures
          });
          sendHistoryUpdate();
        }
        var subagentConsumed = await delegationEngine.waitForPendingSubagents(
          pendingSyncSubagents, sessionId, sendEvent, messages, sendHistoryUpdate, signal, sessionCtx
        );
        if (subagentConsumed) {
          fullContent = '';
          maxIterations = Math.min(childGraceLimit, Math.max(maxIterations, iteration + 2));
          continue;
        }

        if (signal?.stopped || signal?.aborted) return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
        if (await inbox.pendingAfterWrites(sessionCtx.instructionOwner, sessionCtx.childInstructions)) {
          messages.push({ role: 'assistant', iteration, content: turnOutcome.iterationContent || '',
            thinking: turnOutcome.iterationThinking, thinkingKey: turnOutcome.iterationThinkingKey, signatures: sessionCtx.signatures });
          sendHistoryUpdate();
          await steer();
          fullContent = '';
          fullThinking = '';
          continue;
        }
        var conclusionOutcome = await rc.concludeTurnOrRequestRefinement({
          provider: provider,
          config: config,
          messages: messages,
          activeToolDefinitions: activeToolDefinitions,
          signal: signal,
          sendEvent: sendEvent,
          sendHistoryUpdate: sendHistoryUpdate,
          sessionId: sessionId,
          workspace: workspace,
          sessionCtx: sessionCtx,
          sessionUsage: sessionUsage,
          activeTrace: startupCtx.activeTrace,
          iterationContent: turnOutcome.iterationContent,
          iterationThinking: turnOutcome.iterationThinking,
          iterationThinkingKey: turnOutcome.iterationThinkingKey,
          fullContent: fullContent,
          fullThinking: fullThinking
        });
        if (conclusionOutcome.limitReason) {
          sessionCtx.limitReason = conclusionOutcome.limitReason;
          break;
        }
        if (conclusionOutcome.result?.stopped) {
          loopExitReason = 'stopped';
          return handleStopRequest(sessionId, sendEvent, conclusionOutcome.result.content, conclusionOutcome.result.thinking);
        }
        if (conclusionOutcome.continueLoop) {
          if (conclusionOutcome.redirected) {
            fullContent = '';
            fullThinking = '';
          }
          continue;
        }
        loopExitReason = agentState.getState(sessionId);
        return conclusionOutcome.result;
      }

      await eb.runToolCallBatch({
        completedToolCalls: turnOutcome.completedToolCalls,
        workspace: workspace,
        sessionId: sessionId,
        traceStepIndex: traceStepIndex,
        sendEvent: sendEvent,
        askPermission: askPermission,
        promptText: userPrompt || effectivePrompt,
        history: history,
        sessionCtx: sessionCtx,
        signal: signal,
        pendingSyncSubagents: pendingSyncSubagents,
        messages: messages,
        iterationContent: turnOutcome.iterationContent,
        iterationThinking: turnOutcome.iterationThinking,
        iterationThinkingKey: turnOutcome.iterationThinkingKey,
        sendHistoryUpdate: sendHistoryUpdate
      });
    }
  } catch (err) {
    if (signal?.stopped || signal?.aborted) {
      loopExitReason = 'stopped';
      return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
    }
    loopExitReason = 'failed';
    // The media runtime already closed its trace and published the error.
    if (mediaStarted && agentState.isTerminal(sessionId)) throw err;
    console.error('[AGENT LOOP] Error in loop:', err);
    if (!agentState.isTerminal(sessionId)) {
      agentState.transitionWithTrace('failed', sessionId, executionTrace);
      events.emit('state_changed', { state: 'failed', sessionId: sessionId });
    }
    try {
      var errText = err ? (err.message || String(err)) : 'Unknown error';
      executionTrace.recordFinalResponse(sessionId, { text: errText, thinking: fullThinking, error: errText, durationMs: 0 });
      var effFailedUsage = te.getEffectiveSessionUsage(sessionUsage, startupCtx.activeTrace);
      var failedTrace = executionTrace.finishRun(sessionId, 'failed', { error: errText, totalTokens: effFailedUsage });
      executionTrace.saveTraceToDisk(null, sessionId);
      if (failedTrace) sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: failedTrace });
    } catch (traceFailErr) {
      console.debug('[AGENT LOOP] Failed trace record skipped:', traceFailErr ? traceFailErr.message : traceFailErr);
    }
    throw err;
  } finally {
    await uploads.release(sessionCtx);
    console.log('[AGENT LOOP] Loop exited: ' + loopExitReason + ' after ' + iteration + ' iteration(s).');
    if (!mediaStarted) sendHistoryUpdate();
  }

  if (signal?.stopped || signal?.aborted) return handleStopRequest(sessionId, sendEvent, fullContent, fullThinking);
  var stalled = sessionCtx.stallCount >= 2 || !!sessionCtx.limitReason;
  var terminalState = stalled ? 'failed' : 'max_iterations';
  var limitMessage = sessionCtx.limitReason || (stalled
    ? 'Stopped repeated operations without progress. Review the last tool result before continuing.'
    : 'Maximum agent iterations reached (' + maxIterations + '). The task may not be complete. Do you want me to continue?');
  // A budget can expire before the first response. Keep the notice separate from provider iterations.
  messages.push({ role: 'assistant', content: limitMessage, runtimeLimit: true });
  sendHistoryUpdate();
  if (!agentState.isTerminal(sessionId)) {
    agentState.transitionWithTrace(terminalState, sessionId, executionTrace);
    events.emit('state_changed', { state: terminalState, sessionId: sessionId });
  }
  try {
    executionTrace.recordFinalResponse(sessionId, { text: fullContent, thinking: fullThinking, durationMs: 0 });
    var effMaxUsage = te.getEffectiveSessionUsage(sessionUsage, startupCtx.activeTrace);
    var maxTrace = executionTrace.finishRun(sessionId, terminalState, { totalTokens: effMaxUsage, error: sessionCtx.limitReason });
    executionTrace.saveTraceToDisk(null, sessionId);
    if (maxTrace) sendEvent({ type: 'trace_updated', sessionId: sessionId, trace: maxTrace });
  } catch (maxTraceErr) {
    console.debug('[AGENT LOOP] Max iterations trace save skipped:', maxTraceErr ? maxTraceErr.message : maxTraceErr);
  }

  sendEvent({ type: EVENT_TYPES.AGENT_STATUS, status: 'preparing_report', sessionId });
  var exhausted = eo.resolve(sessionCtx, sessionId, eo.evaluateReview(sessionCtx), sessionCtx.modifiedTargets?.size || 0, wm.planning(sessionId));
  exhausted.requests = sessionCtx.executionBudget.requests;
  exhausted.tokens = sessionCtx.executionBudget.tokens;
  exhausted.estimatedInput = sessionCtx.requestBreakdown;
  exhausted.toolCalls = sg.collectToolCallSummary(startupCtx.activeTrace);
  if (sessionCtx.limitReason) exhausted.limitReason = sessionCtx.limitReason;
  Object.assign(exhausted, { modelCompleted: false, taskStatus: stalled ? 'blocked' : 'max_iterations', verified: false, planComplete: false });
  sendEvent({
    type: EVENT_TYPES.AGENT_DONE,
    reason: exhausted.taskStatus,
    completionEvidence: exhausted,
    content: fullContent ? fullContent + '\n\n' + limitMessage : limitMessage,
    thinking: fullThinking
  });
  return { content: fullContent, thinking: fullThinking, done: false, maxReached: !stalled, turnEnded: true, taskStatus: exhausted.taskStatus, completionEvidence: exhausted, toolFailures: sessionCtx.failedMutations };
}
