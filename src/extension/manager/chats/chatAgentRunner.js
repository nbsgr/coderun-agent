// chatAgentRunner.js
// Manages active agent runs, abort controllers, streaming agent events, and stop controls.
// Pure functions, traditional function declarations only.

import { runAgent } from '../../agents/orchestration/agent.js';
import * as cf from '../../agents/config/config.js';
import { PROVIDER_DEFAULTS } from '../../agents/config/constants.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as ps from '../../tools/pathSecurity.js';
import * as tm from '../../tools/terminalManager.js';
import * as pm from '../../tools/permissions.js';
import * as dm from '../../tools/diffManager.js';
import * as qm from '../../tools/questionManager.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as et from '../../execution/executionTrace.js';
import * as pc from '../permissions/permissionCoordinator.js';
import * as mu from '../media/mediaUriRewriter.js';
import * as ts from '../tts/ttsControlService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as hh from './hydrateChatHistoryFromStorage.js';

// ==========================================
// AGENT RUN LIFECYCLE & EVENT STREAMING
// ==========================================

var abortControllers = {};
var activeRunPromises = {};

export function getAbortControllers() {
  return abortControllers;
}

export function isSessionRunning(convSessionId) {
  return Boolean(convSessionId && activeRunPromises[convSessionId]);
}

function resolveTrustedWorkspace(requestedWorkspace) {
  var trustedWs = wc.getWorkspaceFolder() || '';
  if (!requestedWorkspace || typeof requestedWorkspace !== 'string') {
    return trustedWs;
  }
  if (!trustedWs) {
    return requestedWorkspace;
  }
  var check = ps.resolveSafePath(requestedWorkspace, trustedWs);
  return check && check.safe && check.canonicalPath ? check.canonicalPath : trustedWs;
}

export function handleAgentEvent(webview, event, extensionContext) {
  var eventForWebview = event;
  if (event && event.type === 'request_diff' && event.deferred) {
    eventForWebview = {};
    for (var key in event) {
      if (key !== 'deferred') eventForWebview[key] = event[key];
    }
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

export async function startChatSession(message, webview, extensionContext) {
  if (!message || typeof message !== 'object') return;
  var convSessionId = '';
  var abortCtrl = null;
  var runPromise = null;
  var resolveRunDone = null;

  try {
    var userPrompt = message.message;
    var userImage = message.image || null;
    var history = message.history;
    var workspaceFolder = resolveTrustedWorkspace(message.workspaceFolder);
    convSessionId = message.conversationId || message.sessionId || (history && history.length > 0 ? String(history[0].session_id || '') : '') || ('session_' + Date.now());

    // Abort any running execution for the same session before starting a replacement turn
    if (abortControllers[convSessionId]) {
      try {
        abortControllers[convSessionId].abort();
        abortControllers[convSessionId].stopped = true;
      } catch (abErr) {
        console.debug('[CHAT] Abort error on startChat:', abErr ? abErr.message : abErr);
      }
    }

    if (activeRunPromises[convSessionId]) {
      try {
        await activeRunPromises[convSessionId];
      } catch (prevErr) {
        console.debug('[CHAT] Prior run completed with error before replacement:', prevErr ? prevErr.message : prevErr);
      }
    }

    if (!history || history.length === 0) {
      tm.resetTerminal(convSessionId);
      pm.resetChatDecisions(convSessionId);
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
    var modelContextWindow = Number(message.contextWindow);
    if (Number.isFinite(modelContextWindow) && modelContextWindow > 0) {
      providerConfig.contextLength = Math.floor(modelContextWindow);
    }
    if (message.chatId) {
      providerConfig.chatId = message.chatId;
    }

    if (!providerConfig.model) {
      wr.postWebviewMessage(webview, {
        type: 'agentEvent',
        event: { type: 'stream_error', error: 'No model configured. Please select a model in the CodeRun model dropdown.' }
      }, '[CHAT]');
      return;
    }

    if (cf.needsApiKey(providerConfig.provider) && !providerConfig.apiKey) {
      wr.postWebviewMessage(webview, {
        type: 'agentEvent',
        event: { type: 'stream_error', error: 'API key required for ' + providerConfig.provider + '. Please set it in CodeRun settings.' }
      }, '[CHAT]');
      return;
    }

    function onSendTerminalEvent(ev) {
      wr.postWebviewMessage(webview, { type: 'agentEvent', event: ev }, '[CHAT]');
    }
    tm.setSendEventCallback(onSendTerminalEvent, convSessionId);

    abortControllers[convSessionId] = new AbortController();
    abortCtrl = abortControllers[convSessionId];
    abortCtrl.stopped = false;
    runPromise = new Promise(function initRunBarrier(resolve) {
      resolveRunDone = resolve;
    });
    activeRunPromises[convSessionId] = runPromise;

    function onAgentEvent(ev) {
      handleAgentEvent(webview, ev, extensionContext);
    }
    function onAskPermission(tool, args, tcId, sendEv, sId, pId) {
      return pc.handleAskPermission(webview, tool, args, tcId, sId || convSessionId, pId || convSessionId);
    }

    providerConfig.sessionId = convSessionId;
    providerConfig.conversationId = convSessionId;
    history = hh.hydrateHistoryFromStorage(extensionContext, convSessionId, history);
    await runAgent(userPrompt, providerConfig.model, workspaceFolder, history, providerConfig, onAgentEvent, onAskPermission, {
      signal: abortCtrl,
      image: userImage,
      sessionId: convSessionId,
      isContinuation: Boolean(message.isContinuation),
      compactCheckpoint: message.compactCheckpoint || null
    });

    if (extensionContext && extensionContext.globalStorageUri) {
      try {
        await et.saveTraceToDisk(extensionContext.globalStorageUri.fsPath, convSessionId);
      } catch (trSaveErr) {
        console.warn('[CHAT] Trace save error on runAgent complete:', trSaveErr ? trSaveErr.message : trSaveErr);
      }
    }
    wr.postWebviewMessage(webview, {
      type: 'agentEvent',
      event: {
        type: 'stream_end',
        stopped: abortCtrl.stopped
      }
    }, '[CHAT]');
  } catch (err) {
    console.error('[EXTENSION] Agent error:', err);
    var errMsg = err ? (err.message || String(err)) : 'Unknown error';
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
    wr.postWebviewMessage(webview, {
      type: 'agentEvent',
      event: {
        type: 'stream_error',
        error: errMsg,
        isAuthError: Boolean(err && err.isAuthError),
        isCaptcha: Boolean(err && err.isCaptcha),
        captchaUrl: (err && err.captchaUrl) || ''
      }
    }, '[CHAT]');
  } finally {
    if (convSessionId && abortCtrl && abortControllers[convSessionId] === abortCtrl) {
      delete abortControllers[convSessionId];
    }
    if (convSessionId && runPromise && activeRunPromises[convSessionId] === runPromise) {
      delete activeRunPromises[convSessionId];
    }
    if (typeof resolveRunDone === 'function') {
      resolveRunDone();
    }
  }
}

export function stopChatSession(message) {
  var stopSessionId = (message && (message.sessionId || message.conversationId)) || '';
  if (stopSessionId) {
    if (abortControllers[stopSessionId]) {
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
      if (abortControllers[sidKey]) {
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
