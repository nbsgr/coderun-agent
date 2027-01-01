import * as roles from '../models/roles.js';
import * as inbox from './inbox.js';
import * as hr from './hookHistory.js';
import * as wm from '../agent/workModes.js';
// chatAgentRunner.js
// Manages active agent runs, abort controllers, streaming agent events, and stop controls.
// Pure functions, traditional function declarations only.

import * as redactor from '../traces/traceRedactor.js';
import * as classifier from '../../providers/modelClassifier.js';
import * as vt from './commit/verifyTurn.js';
import * as cr from 'node:crypto';
import * as oj from '../../repository/chats/journal/openTurnJournal.js';
import * as rj from './recoverTurnJournals.js';
import * as delivery from '../terminal/terminalDelivery.js';
import * as th from './trackTurnHistory.js';
import { runAgent } from '../../agents/orchestration/agent.js';
import * as cf from '../../agents/config/config.js';
import { PROVIDER_DEFAULTS } from '../../agents/config/constants.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as ps from '../../tools/pathSecurity.js';
import * as tm from '../../tools/terminalManager.js';
import * as pm from '../../tools/permissions.js';
import * as modes from '../../tools/permissionModes.js';
import * as dm from '../../tools/diffManager.js';
import * as qm from '../../tools/questionManager.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as et from '../../execution/executionTrace.js';
import * as pc from '../permissions/permissionCoordinator.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as ts from '../tts/ttsControlService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as mm from '../../mcp/mcpManager.js';
import * as hh from './hydrateChatHistoryFromStorage.js';
import * as ccs from '../../repository/chats/compactionCheckpointStore.js';
import * as csv from './conversationsService.js';
import * as uh from '../agent/uiHistoryMirrorService.js';
import * as rocl from '../../context/compaction/budget/resolveOllamaContextLimit.js';
import * as po from '../../providers/providerOllama.js';
import * as dtm from '../dictationManager.js';
import * as vs from 'vscode';

// ==========================================
// AGENT RUN LIFECYCLE & EVENT STREAMING
// ==========================================

var abortControllers = {};
var activeRunPromises = {};

export async function archiveCompactedHistoryMessages(extensionContext, conversationId, messages) {
  var result = await csv.saveConversationDeltaOnHost({
    conversationId: conversationId,
    delta: { upsertMessages: messages }
  }, null, extensionContext);
  if (!result || result.ok !== true) {
    throw new Error('Failed to archive compacted conversation messages for ' + conversationId + ': ' + (result?.error || result?.conflicts?.[0]?.reason || 'unknown storage error'));
  }
  return result;
}

// Return a stable snapshot for cancellation barriers.
export function pendingRuns(id) {
  if (!id) return Object.values(activeRunPromises);
  return activeRunPromises[id] ? [activeRunPromises[id]] : [];
}

export function getAbortControllers() {
  return abortControllers;
}

export function isSessionRunning(convSessionId) {
  return Boolean(convSessionId && activeRunPromises[convSessionId]);
}

export function isOpenProject(root, resolved) {
  for (var folder of vs.workspace?.workspaceFolders || []) if (folder.uri.fsPath === root && resolved === root) return true;
  return false;
}

export function resolveTrustedWorkspace(requestedWorkspace) {
  var trustedWs = wc.getWorkspaceFolder() || '';
  if (!requestedWorkspace || typeof requestedWorkspace !== 'string') {
    return trustedWs;
  }
  for (var folder of vs.workspace?.workspaceFolders || []) {
    if (folder.uri.fsPath === requestedWorkspace) return requestedWorkspace;
  }
  if (!trustedWs) {
    return requestedWorkspace;
  }
  var check = ps.resolveSafePath(requestedWorkspace, trustedWs);
  return check && check.safe && check.canonicalPath ? check.canonicalPath : trustedWs;
}

async function syncMcpSnapshotToWebview(webview) {
  try {
    var mcpList = await mm.getServersSummary();
    var bTools = mm.getBuiltinAgentTools();
    wr.postWebviewMessage(webview, {
      type: 'mcpServersLoaded',
      servers: mcpList,
      builtinAgentTools: bTools
    }, '[CHAT]');
  } catch (mcpSyncErr) {
    console.warn('[CHAT] Failed to sync MCP snapshot to webview:', mcpSyncErr ? mcpSyncErr.message : mcpSyncErr);
  }
}

function terminalSender(webview) {
  function postTerminal(ev) {
    wr.postWebviewMessage(webview, { type: 'agentEvent', event: ev }, '[CHAT]');
  }
  return postTerminal;
}

export function handleAgentEvent(webview, event, extensionContext) {
  if (event && event.type === 'mcp_servers_updated') {
    syncMcpSnapshotToWebview(webview);
    return;
  }

  var eventForWebview = event;
  if (event && event.type === 'request_diff' && event.deferred) {
    eventForWebview = {};
    for (var key in event) {
      if (key !== 'deferred') eventForWebview[key] = event[key];
    }
  }

  if (eventForWebview?.type === 'chat_history_update') {
    eventForWebview = structuredClone(eventForWebview);
  }
  mu.convertMediaPathsToWebviewUris(webview, eventForWebview);
  wr.postWebviewMessage(webview, { type: 'agentEvent', event: eventForWebview }, '[CHAT]');

  if (event && event.type === 'trace_updated' && event.sessionId && extensionContext && extensionContext.globalStorageUri) {
    et.saveTraceToDisk(extensionContext.globalStorageUri.fsPath, event.sessionId).catch(function onTraceSaveError(err) {
      console.warn('[CHAT] Failed to persist live trace:', err ? err.message : err);
    });
  }
  if (event && event.type === 'request_diff' && event.id) {
    dm.storePatch(event);
  }
}

export function isConversationActive(conversationId) {
  return Boolean(conversationId && activeRunPromises[conversationId]);
}

import * as attachmentsPolicy from '../../providers/attachmentPolicy.js';

export async function startChatSession(message, webview, extensionContext) {
  if (!message || typeof message !== 'object') return;
  var convSessionId = '';
  var abortCtrl = null;
  var runId = cr.randomUUID();
  var sequence = 0;
  var journal;
  var committed = false;
  var completedNormally = false;
  var savingTurn = false;
  var terminalError;
  var capture;
  var runPromise = null;
  var resolveRunDone = null;
  var releaseMode;

  async function saveHookHistory() {
    var patch = hr.patch(capture);
    if (!patch) return;
    try {
      var result = await csv.saveConversationDeltaOnHost({
        conversationId: convSessionId, delta: { upsertMessages: [patch] }
      }, webview, extensionContext);
      if (!result.ok) console.warn('[HOOK] Could not save chat activity:', result.error);
    } catch (error) {
      console.warn('[HOOK] Could not save chat activity:', error.message);
    }
  }

  try {
    var userPrompt = message.message;
    var userImage = message.image || null;
    var images = Array.isArray(message.images) ? message.images : [];
    var attachments = Array.isArray(message.attachments) ? message.attachments : [];
    var history = message.history;
    var workspaceFolder = resolveTrustedWorkspace(message.workspaceFolder);
    convSessionId = message.conversationId || message.sessionId || (history && history.length > 0 ? String(history[0].session_id || '') : '') || ('session_' + Date.now());

    // Reserve before the first await. Replacement requests form an ordered chain.
    if (message.projectRoot && !isOpenProject(message.projectRoot, workspaceFolder)) throw new Error('The selected workspace folder is no longer open. Choose @workspace again.');
    var previous = activeRunPromises[convSessionId];
    if (previous && message.queuedId) return;
    var mode = modes.ensurePermissionMode(convSessionId);
    if ((message.permissionMode && message.permissionMode !== mode) ||
        (message.workMode && message.workMode !== wm.state(convSessionId).workMode)) {
      modes.publishMode(convSessionId, webview);
      wr.postWebviewMessage(webview, { type: 'agentEvent', event: {
        type: 'stream_error', sessionId: convSessionId, nonRetryable: true,
        error: 'Chat mode or permissions changed. Check the selected mode and send again.'
      } }, '[CHAT]');
      return;
    }
    releaseMode = modes.reserveMode(convSessionId, webview);
    if (previous) stopChatSession({ sessionId: convSessionId });
    abortCtrl = new AbortController();
    abortCtrl.stopped = false;
    abortControllers[convSessionId] = abortCtrl;
    function reserve(resolve) { resolveRunDone = resolve; }
    runPromise = new Promise(reserve);
    activeRunPromises[convSessionId] = runPromise;
    if (previous) await previous;
    if (abortCtrl.stopped) return;
    if (!wm.begin(convSessionId, message.runRevision, message.isContinuation)) {
      throw new Error('The approved plan changed. Review the current revision before starting Act.');
    }
    modes.publishMode(convSessionId, webview);
    async function recordSteering(entries) {
      if (!journal) return;
      var changes = [];
      for (var entry of entries) {
        var change = { role: 'user', kind: 'user', content: entry.text, msgId: entry.id, isSteering: true, runId, timestamp: Date.now() };
        changes.push(change);
        capture.messages.set(change.msgId, change);
      }
      journal.record('history', changes);
      await journal.flush();
    }
    inbox.open(convSessionId, runId, extensionContext, webview, message.queuedId, userPrompt, recordSteering);

    wr.postWebviewMessage(webview, { type: 'agentEvent', event: {
      type: 'run_started', runId, sessionId: convSessionId, sequence: 0
    } }, '[CHAT]');
    if (!history || history.length === 0) {
      tm.resetTerminal(convSessionId);
      // A retry can have empty history in the same chat. Decisions belong to the session.
    }

    var providerName = message.provider || '';
    var frontendModel = message.model || '';
    var providerConfig;
    if (providerName && (PROVIDER_DEFAULTS[providerName] || providerName.startsWith('compatible:'))) {
      providerConfig = await cf.getProviderConfigByName(extensionContext, providerName);
    } else {
      providerConfig = await cf.getProviderConfigWithKey(extensionContext);
    }

    if (frontendModel && frontendModel.trim()) {
      providerConfig.model = frontendModel.trim();
    }
    var role = (userImage || images.length) && roles.configured('vision') ? 'vision' : wm.planning(convSessionId) ? 'planning' :
      ['review','summarization'].includes(message.modelRole) ? message.modelRole : null;
    if (role) providerConfig = await roles.resolve(extensionContext, role, providerConfig);
    var modelContextWindow = providerConfig.modelRole ? 0 : Number(message.contextWindow);
    if (Number.isFinite(modelContextWindow) && modelContextWindow > 0) {
      providerConfig.contextLength = Math.floor(modelContextWindow);
    }
    if (message.chatId) {
      providerConfig.chatId = message.chatId;
    }

    if (!providerConfig.model) {
      wr.postWebviewMessage(webview, {
        type: 'agentEvent',
        event: { type: 'stream_error', sessionId: convSessionId, runId, error: 'No model configured. Please select a model in the CodeRun model dropdown.' }
      }, '[CHAT]');
      return;
    }

    var modality = classifier.extractModelModality(providerConfig.model);
    await cf.loadInputs(providerConfig);
    try {
      attachmentsPolicy.validate(providerConfig, attachments, userImage ? [userImage] : images);
    } catch (invalid) {
      invalid.attachmentRejected = true;
      throw invalid;
    }
    if ((images.length || attachments.length || userImage) && ['image', 'video'].includes(modality)) {
      throw new Error('Choose a chat model that supports visual input for attachments.');
    }
    var modelError = classifier.chatModelError(providerConfig.model, modality);
    if (modelError) {
      wr.postWebviewMessage(webview, {
        type: 'agentEvent',
        event: {
          type: 'stream_error', sessionId: convSessionId, runId, nonRetryable: true,
          blockedModel: providerConfig.model, blockedModality: modality, provider: providerConfig.provider,
          error: modelError
        }
      }, '[CHAT]');
      return;
    }

    if (cf.needsApiKey(providerConfig.provider, providerConfig.apiType) && !providerConfig.apiKey) {
      wr.postWebviewMessage(webview, {
        type: 'agentEvent',
        event: { type: 'stream_error', sessionId: convSessionId, runId, error: providerConfig.provider === 'bedrock'
          ? 'Enter a Bedrock API key or select AWS credentials in CodeRun settings.'
          : 'API key required for ' + providerConfig.provider + '. Please set it in CodeRun settings.' }
      }, '[CHAT]');
      return;
    }

    if (abortCtrl.stopped) return;
    journal = await oj.openTurnJournal(extensionContext, convSessionId, runId);
    capture = { id: convSessionId, journal, messages: new Map(), hooks: new Map(), promptId: message.promptId };
    if (journal && !message.isContinuation) {
      var prompt = { role: 'user', kind: 'user', msgId: message.promptId || runId + '-prompt', content: userPrompt ?? '',
        model: providerConfig.model, provider: providerConfig.provider, runId, timestamp: Date.now() };
      if (userImage) prompt.image = userImage;
      if (images.length) {
        prompt.images = images;
        if (Array.isArray(message.imageNames)) {
          prompt.imageNames = [];
          for (var label of message.imageNames.slice(0, images.length)) {
            prompt.imageNames.push(typeof label === 'string' ? label.replace(/[\x00-\x1f]/g, ' ').slice(0, 255) : '');
          }
        }
      }
      if (attachments.length) prompt.attachments = attachments;
      capture.promptId = prompt.msgId;
      journal.record('prompt', prompt);
      await journal.flush();
    }

    if (message.queuedId) await inbox.accept(convSessionId, runId);

    var postTerminal = terminalSender(webview);
    function onSendTerminalEvent(ev) {
      delivery.deliver(webview, Object.assign({ sessionId: convSessionId, runId }, ev), postTerminal);
    }
    tm.setSendEventCallback(onSendTerminalEvent, convSessionId);

    function onAgentEvent(ev) {
      if (ev.type === 'steering_received' && (!ev.sessionId || ev.sessionId === convSessionId)) {
        var change = capture.messages.get(ev.correction.msgId) || { ...ev.correction, runId, timestamp: Date.now() };
        ev = { type: 'chat_history_update', messages: [change], steering: true, hostDelta: true, sessionId: convSessionId };
      }
      ev.runId = runId;
      ev.sequence = ++sequence;
      ev.eventId = runId + '-' + sequence;
      if (ev.type === 'usage' || ev.type === 'context_estimate') {
        ev.provider ||= providerConfig.provider || providerName;
        ev.model ||= providerConfig.model;
      }
      ev.conversationId = convSessionId;
      if (!ev.sessionId) ev.sessionId = convSessionId;
      if (journal && ev.type === 'chat_history_update' && !ev.hostDelta && ev.sessionId === convSessionId) {
        ev = Object.assign({}, ev);
        th.trackTurnHistory(capture, ev);
      }
      if (ev.type === 'hook_status' && ev.hook) {
        if (!hr.track(capture, ev)) return;
        if (capture.finished && !['running', 'queued'].includes(ev.hook.status)) void saveHookHistory();
      }
      handleAgentEvent(webview, ev, extensionContext);
    }
    function onAskPermission(tool, args, tcId, sendEv, sId, pId) {
      return pc.handleAskPermission(webview, tool, args, tcId, sId || convSessionId, pId || convSessionId);
    }

    if (providerConfig.modelRole) wr.postWebviewMessage(webview, { type: 'inboxState', conversationId: convSessionId,
      roleInfo: role + ' · ' + providerConfig.provider + ' / ' + providerConfig.model }, '[CHAT]');
    providerConfig.learn = message.learn === true;
    providerConfig.countRequests = true;
    providerConfig.sessionId = convSessionId;
    providerConfig.conversationId = convSessionId;
    // Turn off any active speech recognition immediately before dispatching the agent turn asynchronously
    if (dtm.isDictationActive()) {
      dtm.stopDictationSession().catch(function onStopDictOnSendErr(dictErr) {
        console.debug('[DICTATION] Non-fatal dictation stop during startChat:', dictErr ? dictErr.message : dictErr);
      });
    }
    // Ensure any queued UI delta or dirty conversation write commits before reading authoritative disk history
    savingTurn = true;
    var initialSave = await csv.flushDirtyConversations(extensionContext);
    if (initialSave.result && !initialSave.result.ok && !(journal && initialSave.result.stale)) throw new Error('Could not save prompt');
    if (abortCtrl.stopped) return;
    // An idempotent prompt upsert covers a lost webview save without duplicating history.
    if (prompt) {
      var promptSave = await csv.saveConversationDeltaOnHost({
        conversationId: convSessionId, delta: { upsertMessages: [prompt] }
      }, webview, extensionContext);
      if (!promptSave.ok || promptSave.conflicts?.length) throw new Error('Prompt commit failed');
    }
    savingTurn = false;
    var v2CompactionRecord = ccs.loadCompactionCheckpoint(extensionContext, convSessionId);
    if (!ccs.matchesProfile(v2CompactionRecord, providerConfig) ||
        (v2CompactionRecord?.lastEffectiveInputLimit && providerConfig.contextLength > 2 * v2CompactionRecord.lastEffectiveInputLimit)) {
      // Rehydrate original turns for the new budget. The previous checkpoint stays on disk.
      v2CompactionRecord = null;
      message = { ...message, compactCheckpoint: null };
    }
    var skipBlobsUpToSeq = (v2CompactionRecord && v2CompactionRecord.stepFoldUpToSeq) ||
      (message.compactCheckpoint && message.compactCheckpoint.compactedUpToSeq) ||
      0;
    var hydrationWindow = hh.resolveHostHydrationWindow(v2CompactionRecord, message.compactCheckpoint || null, null);
    history = await hh.hydrateHistoryFromStorageAsync(extensionContext, convSessionId, history, {
      // An empty client history can still belong to a saved conversation.
      // Reuse its sequence numbers after the host has committed the new prompt.
      historyMode: (prompt && !history?.length) || (journal && message.isContinuation) ? 'host_authoritative' : (message.historyMode || ''),
      skipBlobsUpToSeq: skipBlobsUpToSeq,
      v2CompactionRecord: v2CompactionRecord,
      compactCheckpoint: message.compactCheckpoint || null
    });

    // Failure notices belong to the transcript only, never to the provider conversation.
    var nextHistorySeq = 1;
    if (Array.isArray(history)) {
      if (message.isContinuation) capture.priorIds = new Set();
      // Continue must not reuse the sequence occupied by a hidden failure notice.
      for (var entry of history) {
        if (capture.priorIds && entry?.msgId && entry.result?.status !== 'pending') capture.priorIds.add(entry.msgId);
        if (Number.isSafeInteger(entry?.seq)) nextHistorySeq = Math.max(nextHistorySeq, entry.seq + 1);
      }
      history = history.filter(isProviderMessage);
    }
    var archivePruneInFlight = false;
    async function flushLiveArchiveAndPrune(liveSessionCtx, nextRec) {
      if (archivePruneInFlight || !liveSessionCtx || !extensionContext || !extensionContext.globalStorageUri || !convSessionId) {
        return 0;
      }
      if (!Array.isArray(liveSessionCtx.immutableUiMessages) || liveSessionCtx.immutableUiMessages.length === 0) {
        return 0;
      }
      var lSnapSeq = (nextRec && nextRec.ledgerSnapshot && typeof nextRec.ledgerSnapshot.upToSeq === 'number') ? nextRec.ledgerSnapshot.upToSeq : 0;
      var sSnapSeq = (nextRec && nextRec.stepFoldSnapshot && typeof nextRec.stepFoldSnapshot.upToSeq === 'number') ? nextRec.stepFoldSnapshot.upToSeq : 0;
      var safeCutSeq = Math.max(lSnapSeq, sSnapSeq);
      if (safeCutSeq <= 0) return 0;

      if (!extensionContext.globalStorageUri) return 0;

      archivePruneInFlight = true;
      try {
        var mirror = liveSessionCtx.immutableUiMessages;
        var toFlush = [];
        for (var fi = 0; fi < mirror.length; fi++) {
          var fm = mirror[fi];
          if (fm && typeof fm.seq === 'number' && fm.seq > 0 && fm.seq <= safeCutSeq) {
            toFlush.push(fm);
          }
        }
        if (toFlush.length > 0) {
          await archiveCompactedHistoryMessages(extensionContext, convSessionId, toFlush);
        }
        var keepAnchorSeq = (nextRec && nextRec.stepFoldSnapshot && typeof nextRec.stepFoldSnapshot.turnStartSeq === 'number')
          ? nextRec.stepFoldSnapshot.turnStartSeq
          : 0;
        return uh.pruneCompactedImmutableMirrorEntries(liveSessionCtx, safeCutSeq, keepAnchorSeq);
      } catch (pruneErr) {
        console.debug('[AGENT LOOP] Live marathon archive prune skipped:', pruneErr ? pruneErr.message : pruneErr);
        return 0;
      } finally {
        archivePruneInFlight = false;
      }
    }

    // Read external compaction checkpoint, budget ceiling, and per-model Ollama num_ctx
    var vsCfg = vs.workspace && typeof vs.workspace.getConfiguration === 'function' ? vs.workspace.getConfiguration('coderun') : null;
    providerConfig.learningDetail = vsCfg?.get?.('learningDetail', 'changes');
    providerConfig.walkthroughHistory = vsCfg?.get?.('walkthroughHistory', 1) ?? 1;
    var compactionEngineSetting = 'unified';
    var workingCeilingSetting = (vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('compaction.workingCeiling')) || 1000000;
    var tokenSaverSetting = Boolean(vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('compaction.tokenSaver'));
    var ollamaNumCtxSetting = Number((vsCfg && typeof vsCfg.get === 'function' && vsCfg.get('ollama.numCtx')) || 0);
    if (ollamaNumCtxSetting >= 1024) {
      providerConfig.ollamaNumCtx = ollamaNumCtxSetting;
    }
    if (providerConfig.provider === 'ollama' && !(Number.isFinite(modelContextWindow) && modelContextWindow > 0)) {
      var psCtx = ollamaNumCtxSetting >= 1024
        ? ollamaNumCtxSetting
        : await po.fetchRunningPsContextLength(providerConfig.baseUrl, providerConfig.model);
      var ollamaRes = rocl.resolveOllamaContextLimit(
        Object.assign({}, providerConfig, { ollamaNumCtx: ollamaNumCtxSetting }),
        psCtx > 0 ? { models: [{ name: providerConfig.model, model: providerConfig.model, context_length: psCtx }] } : null
      );
      if (ollamaRes.window >= 1024) {
        providerConfig.contextLength = ollamaRes.window;
      }
      if (ollamaRes.warning) {
        console.warn(ollamaRes.warning);
      }
    }

    if (abortCtrl.stopped) return;
    var outcome = await runAgent(userPrompt, providerConfig.model, workspaceFolder, history, providerConfig, onAgentEvent, onAskPermission, {
      journal,
      promptId: prompt?.msgId || message.promptId,
      signal: abortCtrl,
      image: userImage,
      images, attachments,
      shareAttachments: message.shareAttachments === true,
      uploadAttachments: message.uploadAttachments === true,
      sessionId: convSessionId,
      isContinuation: Boolean(message.isContinuation),
      compactCheckpoint: message.compactCheckpoint || null,
      extensionContext: extensionContext || null,
      v2CompactionRecord: v2CompactionRecord,
      compactionEngine: compactionEngineSetting,
      compactionSettings: { workingCeiling: workingCeilingSetting, tokenSaver: tokenSaverSetting },
      historyTailHydrated: hydrationWindow.isTailHydrated,
      nextHistorySeq,
      flushLiveArchiveAndPrune: flushLiveArchiveAndPrune
    });

    // A finished turn is already saving. A late Stop must not split its transcript
    // and approved revision into completed and interrupted states.
    var turnEnded = outcome?.turnEnded || outcome?.done;
    if (turnEnded && !abortCtrl.stopped) abortCtrl.finalizing = true;
    if (extensionContext && extensionContext.globalStorageUri) {
      try {
        await et.saveTraceToDisk(extensionContext.globalStorageUri.fsPath, convSessionId);
      } catch (trSaveErr) {
        console.warn('[CHAT] Trace save error on runAgent complete:', trSaveErr ? trSaveErr.message : trSaveErr);
      }
    }
    // Keep the approved text on the original reply, using its existing ID and journal.
    var completedPlan = abortCtrl.stopped ? undefined : outcome?.completedPlan;
    var completionEvidence = outcome?.completionEvidence;
    if (journal && (completedPlan || completionEvidence)) {
      var reply;
      for (var record of capture.messages.values()) {
        if (record.role === 'assistant') reply = record;
      }
      if (reply) onAgentEvent({ type: 'chat_history_update', messages: [{ ...reply, completedPlan, completionEvidence }], plan: capture.plan });
    }
    savingTurn = true;
    // Snapshot receipts belong to the originating view. Only the verified journal
    // and its own delta determine whether this host turn is durable.
    var finalSave = await csv.flushDirtyConversations(extensionContext);
    if (!journal && finalSave.result && !finalSave.result.ok) throw new Error('Failed to commit chat history');
    if (journal) {
      await journal.flush();
      if (turnEnded && !abortCtrl.stopped) {
        vt.verifyTurn(capture.messages.values(), journal.manifest);
      }
      var updates = Array.from(capture.messages.values());
      var activity = hr.patch(capture);
      if (activity) updates.push(activity);
      capture.finished = true;
      if (updates.length) {
        var saved = await csv.saveConversationDeltaOnHost({
          conversationId: convSessionId, delta: { plan: capture.plan, upsertMessages: updates }
        }, webview, extensionContext);
        var assigned = new Set();
        for (var assignment of saved.seqAssigns || []) {
          if (capture.messages.has(assignment.msgId) && assignment.seq > 0) assigned.add(assignment.msgId);
        }
        if (!saved.ok || saved.conflicts?.length || assigned.size !== capture.messages.size) throw new Error('Chat commit failed. Recovery journal retained.');
      }
      if (turnEnded && !abortCtrl.stopped) {
        journal.record('committed', { status: outcome.taskStatus || 'completed' });
        await journal.flush();
        committed = true;
        completedNormally = Boolean(outcome?.done);
        if (outcome.done && outcome.planDraft) wm.draft(convSessionId, outcome.planDraft);
        if (completedPlan) wm.complete(convSessionId, completedPlan.revision);
      }
    }
    wr.postWebviewMessage(webview, {
      type: 'agentEvent',
      event: {
        type: 'stream_end', sessionId: convSessionId, runId, committed, completedPlan,
        completionEvidence: mu.renderEvidence(webview, completionEvidence),
        stopped: abortCtrl.stopped
      }
    }, '[CHAT]');
  } catch (err) {
    console.error('[EXTENSION] Agent error:', err);
    var errMsg = redactor.redactSensitiveData(String(err?.message || err || 'Unknown error'));
    var mismatch = /is an? (decision|embedding) model|use the (decision|embedding) generation api/i.exec(errMsg);
    var blockedModality = mismatch ? (mismatch[1] || mismatch[2]).toLowerCase() : '';
    // Retrying a failed commit as a model turn could repeat completed operations.
    var nonRetryable = Boolean(savingTurn || blockedModality || err?.attachmentRejected) || err?.status === 400;
    if (capture?.hooks.size && !capture.finished) {
      capture.finished = true;
      await saveHookHistory();
    }
    if (journal && !savingTurn && !abortCtrl?.stopped) {
      try {
        journal.record('turn_error', { error: errMsg, nonRetryable });
      } catch (recordError) {
        console.warn('[CHAT] Could not record turn error:', recordError.message);
      }
    }
    if (convSessionId) {
      try {
        var failedTrace = et.finishRun(convSessionId, 'failed', { error: errMsg });
        if (extensionContext && extensionContext.globalStorageUri) {
          await et.saveTraceToDisk(extensionContext.globalStorageUri.fsPath, convSessionId);
        }
        if (failedTrace) {
          wr.postWebviewMessage(webview, { type: 'agentEvent', event: { type: 'trace_updated', sessionId: convSessionId, trace: failedTrace } }, '[CHAT]');
        }
      } catch (failedTrErr) {
        console.debug('[CHAT] Failed trace save error:', failedTrErr ? failedTrErr.message : failedTrErr);
      }
    }
    terminalError = {
        type: 'stream_error', sessionId: convSessionId, runId,
        error: errMsg, nonRetryable, attachmentRejected: Boolean(err?.attachmentRejected), blockedModality, blockedModel: blockedModality ? providerConfig?.model : undefined,
        provider: providerConfig?.provider, saveFailed: savingTurn, stopped: Boolean(abortCtrl?.stopped),
        isAuthError: Boolean(err && err.isAuthError),
        isCaptcha: Boolean(err && err.isCaptcha),
        captchaUrl: (err && err.captchaUrl) || ''
    };
  } finally {
    if (journal) {
      try {
        await journal.close(committed);
        if (!committed) {
          // Preserve interrupted output before a replacement may start in this chat.
          var restored = await rj.recoverTurnJournals(extensionContext, csv.saveConversationDeltaOnHost, journal.file);
          if (restored.messages.length) {
            wr.postWebviewMessage(webview, { type: 'recoveredTurn', conversationId: convSessionId, ...restored }, '[CHAT]');
          }
        }
      } catch (error) {
        console.error('[CHAT] Journal close failed:', error.message);
        terminalError = { ...terminalError, type: 'stream_error', sessionId: convSessionId, runId,
          saveFailed: true, nonRetryable: true,
          error: (terminalError?.error ? terminalError.error + '\n' : '') + 'Chat journal could not be saved: ' + error.message };
      }
    }
    // Merge recovery into the still-streaming chat before exposing retry controls.
    if (terminalError) wr.postWebviewMessage(webview, { type: 'agentEvent', event: terminalError }, '[CHAT]');
    if (convSessionId && abortCtrl && abortControllers[convSessionId] === abortCtrl) {
      delete abortControllers[convSessionId];
    }
    if (convSessionId && runPromise && activeRunPromises[convSessionId] === runPromise) {
      delete activeRunPromises[convSessionId];
    }
    releaseMode?.();
    try { await inbox.close(convSessionId, runId, committed && !terminalError && !abortCtrl?.stopped && completedNormally); }
    catch (error) { console.warn('[CHAT] Queue persistence failed', error.message); }
    if (typeof resolveRunDone === 'function') {
      resolveRunDone();
    }
  }
}

function isProviderMessage(message) {
  return !message?.turnError && !(message?.isSystemFeedback && (['verification_review', 'loop_hygiene'].includes(message.feedbackType) || message.source === 'subagent_result'));
}

export function stopChatSession(message) {
  var stopSessionId = (message && (message.sessionId || message.conversationId)) || '';
  if (stopSessionId) {
    if (abortControllers[stopSessionId] && !abortControllers[stopSessionId].finalizing) {
      try { abortControllers[stopSessionId].abort(); } catch (e) {
        console.debug('[CHAT] Abort error on stopChat:', e ? e.message : e);
      }
      abortControllers[stopSessionId].stopped = true;
    }
    pm.cancelSessionPending(stopSessionId);
    dm.cancelSession(stopSessionId);
    qm.cancelSessionQuestions(stopSessionId);
    var stopTarget = (message && message.target) || 'foreground';
    tm.stopTerminal(stopSessionId, stopTarget);
    ts.stopSpeechPlayback(stopSessionId);
    sb.stopSubagents(stopSessionId, 'Parent agent stopped');
  } else {
    for (var sidKey in abortControllers) {
      if (abortControllers[sidKey] && !abortControllers[sidKey].finalizing) {
        try { abortControllers[sidKey].abort(); } catch (e2) {
          console.debug('[CHAT] Global abort error:', e2 ? e2.message : e2);
        }
        abortControllers[sidKey].stopped = true;
      }
    }
    pm.cancelAllPermissions();
    dm.cancelAll();
    qm.cancelAllQuestions();
    tm.dispose();
    sb.stopAllSubagents('Parent agent stopped');
    ts.stopSpeechPlayback('');
  }
}
