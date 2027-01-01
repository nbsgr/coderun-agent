import * as groups from '../tools/toolGroups.js';
import * as pl from '../permissions/completedPlan.js';
import * as er from './executionReport.js';
import * as hp from '../hooks/hookProgress.js';
// chatStreamEngine.js
// Drives SSE/NDJSON chat streaming, input composer controls, error recovery, and agent event dispatch.
// Pure functions, traditional function declarations only.

import * as ad from './applyTurnDelta.js';
import * as ca from './composerAttachments.js';
import * as meter from './contextUsage.js';
import * as ru from './requestUsage.js';
import * as sc from './showCommitState.js';
import * as sp from './scheduleThinkingPaint.js';
import * as cb from './chatBubbles.js';
import * as mn from '../models/chatModelNotice.js';
import * as cx from './chatContextState.js';
import * as ck from '../diffs/checkpointRenderer.js';
import * as df from '../diffs/diffCardRenderer.js';
import * as cpick from '../permissions/composerPermissions.js';
import * as pm from '../permissions/permissionCardRenderer.js';
import * as up from '../permissions/unifiedPermissionCardRenderer.js';
import * as qb from '../permissions/questionBannerRenderer.js';
import * as td from '../planning/todosPanelRenderer.js';
import * as sw from './slidingWindowController.js';
import * as tr from '../tools/terminalCardRenderer.js';
import * as tx from '../tools/toolCardRenderer.js';
import * as vm from '../voiceMedia/chatDictationManager.js';
import * as lm from './logChatEventMeta.js';

// ==========================================
// CHAT STREAMING ENGINE, COMPOSER ACTIONS & EVENT ROUTER
// ==========================================

export function setStreaming(chatCtx, on) {
  var S = chatCtx.S;
  if (on && !S.isStreaming) {
    S.toolContext = chatCtx;
    S.toolStartSequence = 0;
    for (var row of chatCtx.conversation?.messages || []) {
      if (row?.seq > S.toolStartSequence) S.toolStartSequence = row.seq;
    }
  } else if (!on && S.isStreaming) {
    if (chatCtx.pendingDiffs?.size) {
      for (var review of chatCtx.msgList.querySelectorAll('.cr-diff-card[data-diff-status="pending"]')) df.setDiffCardStatus(review, 'interrupted');
      chatCtx.pendingDiffs.clear();
    }
    groups.finish(chatCtx);
  }
  S.isStreaming = on;
  cpick.syncPermissionLock(chatCtx);
  if (!on) {
    er.clearPreparation(S.botBody);
    cb.removeCallingIndicator(S);
  }
  var sendBtn = chatCtx.sendBtn;
  var input = chatCtx.input;
  var stopBtn = chatCtx.stopBtn;
  if (sendBtn) sendBtn.disabled = on;
  if (input) {
    input.disabled = on && !chatCtx.syncActions;
    input.classList.toggle('cr-textarea--generating', on);
    if (input.parentNode && input.parentNode.classList && input.parentNode.classList.contains('cr-input-wrap')) {
      input.parentNode.classList.toggle('cr-input-wrap--generating', on);
    }
  }
  if (sendBtn) sendBtn.classList.toggle('cr-send-btn--busy', on);
  if (stopBtn) stopBtn.style.display = on ? 'flex' : 'none';
  if (sendBtn) {
    sendBtn.style.display = on ? 'none' : 'flex';
    if (on) {
      sendBtn.classList.remove('cr-send-btn--active');
    } else {
      var hasText = input && input.value && input.value.trim().length > 0;
      sendBtn.classList.toggle('cr-send-btn--active', Boolean(hasText));
    }
  }
  chatCtx.syncActions?.(on);
}

function resetResponse(S) {
  S.media = null;
  S.fullResponse = '';
  S.thinkingKey = '';
  S.thinkBlock = null; S.iterationThinkBlock = null; S.thinkPre = null; S.thinkText = '';
  S.fullThinking = ''; S.iterationThinking = '';
  S.contentDiv = null; S.contentText = '';
  S.actionList = null; S.actionMap = {};
  S.sources = [];
  S.timeline = null;
}

function appendSteering(chatCtx, ev) {
  var S = chatCtx.S;
  var change = ev.messages[0];
  if (!S.isStreaming || !change?.isSteering || !change.msgId || S.steeringIds?.has(change.msgId)) return;
  S.steeringIds ||= new Set();
  S.steeringIds.add(change.msgId);
  cb.removeCallingIndicator(S);
  cb.removeTyping(S.botBody);
  cb.closeThinkBlock(S);
  cx.closeCurrentContentBlock(S);
  cx.clearStatusLines(S);
  if (S.fullResponse) cb.appendBotCopyButton(S.botBody, S.fullResponse, change.timestamp);
  if (S.botBody && !S.botBody.childElementCount) S.botBody.closest('.cr-row--bot')?.remove();
  cb.appendUserBubble(chatCtx.msgList, change.content, null, change.timestamp);
  S.botBody = cb.appendBotWrapper(chatCtx.msgList);
  hp.bindTurn(S.botBody, hp.lastPrompt(chatCtx.conversation), chatCtx.convId);
  resetResponse(S);
  cb.showCallingIndicator(S, cb.resolveCurrentModel(chatCtx, ev));
  cx.scrollBottom(chatCtx.msgList, true);
}

function clearStreamTurn(chatCtx) {
  chatCtx.isUserStopped = false;
  var S = chatCtx.S;
  if (cx.renderState._renderTimer) { clearTimeout(cx.renderState._renderTimer); cx.renderState._renderTimer = null; }
  if (cx.scrollState._scrollRAF) { cancelAnimationFrame(cx.scrollState._scrollRAF); cx.scrollState._scrollRAF = null; cx.scrollState._scrollTargetEl = null; }
  cx.clearTodosAutoHideTimer();
  cb.removeCallingIndicator(S);
  S.callingIndicator = null;
  S.steeringIds = new Set();
  resetResponse(S);
  S.toolCallBlocks = {};
  S.iterationCount = 0;
  cx.clearStatusLines(S);
  var liveTerminals = {};
  for (var terminalKey of Object.keys(S._terminalCards || {})) {
    var previousTerminal = S._terminalCards[terminalKey];
    if ((previousTerminal?.isConnected || previousTerminal?._toolEntry?.background) && ['running', 'waiting'].includes(previousTerminal.dataset.status)) {
      liveTerminals[terminalKey] = previousTerminal;
    }
  }
  S._terminalCards = liveTerminals;
  S._activeTerminalId = null;
  S._terminalCardOrder = [];
  S.toolCards = {};
  S.startingTerminal = null;
  S._toolQueue = [];
  S._toolIdCounter = 0;
  S._seenToolIds = {};
  S._currentCheckpoints = [];
  S._toolCalls = [];
  if (chatCtx.todosPanel) {
    if (chatCtx.conversation && chatCtx.conversation.plan) {
      td.renderTodos(chatCtx, chatCtx.conversation.plan);
    } else {
      chatCtx.todosPanel.style.display = 'none';
    }
  }
  if (chatCtx.controlsPanel) chatCtx.controlsPanel.style.display = 'none';
  chatCtx.permissionQueue = [];
  qb.clearQuestionBanner(chatCtx);

  var baseUsage = (chatCtx.conversation && chatCtx.conversation.usage) || S.sessionUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, context_limit: 0, requests: 0 };
  S.turnStartUsage = {
    count_calls: baseUsage.count_calls || 0,
    upload_calls: baseUsage.upload_calls || 0,
    failed_calls: baseUsage.failed_calls || 0,
    interrupted_calls: baseUsage.interrupted_calls || 0,
    retries: baseUsage.retries || 0,
    reasoning_tokens: baseUsage.reasoning_tokens || 0,
    prompt_tokens: baseUsage.prompt_tokens || 0,
    completion_tokens: baseUsage.completion_tokens || 0,
    total_tokens: baseUsage.total_tokens || 0,
    estimated_prompt_tokens: baseUsage.estimated_prompt_tokens || 0,
    estimated_completion_tokens: baseUsage.estimated_completion_tokens || 0,
    cached_input_tokens: baseUsage.cached_input_tokens || 0,
    unreported_calls: baseUsage.unreported_calls || 0,
    context_tokens_total: typeof baseUsage.context_tokens_total === 'number'
      ? baseUsage.context_tokens_total
      : (baseUsage.prompt_tokens || 0) + (baseUsage.completion_tokens || 0),
    context_limit: baseUsage.context_limit || 0,
    requests: baseUsage.requests || 0
  };
  S.currentTurnUsage = {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    estimated_prompt_tokens: 0,
    estimated_completion_tokens: 0,
    cached_input_tokens: 0,
    unreported_calls: 0,
    context_tokens_total: 0,
    requests: 0
  };
}

export function handleInputTextChange(input, charCount, sendBtn) {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 180) + 'px';
  if (charCount) charCount.textContent = input.value.length;
  var btn = sendBtn;
  if (!btn && input && input.parentElement) {
    btn = input.parentElement.querySelector('.cr-send-btn');
  }
  if (btn) {
    var hasText = input && input.value && input.value.trim().length > 0;
    btn.classList.toggle('cr-send-btn--active', Boolean(hasText));
  }
}

export function handleInputKeyDown(doSendFn, e) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  if (!e.repeat) doSendFn();
}

export function handleStopButtonClick(chatCtx) {
  chatCtx.isUserStopped = true;
  er.clearPreparation(chatCtx.S?.botBody);
  if (chatCtx.abortCtrl) { chatCtx.abortCtrl.abort(); chatCtx.abortCtrl = null; }
  if (window.VSCODE_API) {
    try {
      window.VSCODE_API.postMessage({ type: 'stopChat', sessionId: chatCtx.convId, conversationId: chatCtx.convId });
    } catch (e) {
      // Intentionally ignore if postMessage is restricted in the current environment
    }
  }
  if (chatCtx && chatCtx.S) {
    cb.removeCallingIndicator(chatCtx.S);
    cb.removeTyping(chatCtx.S.botBody);
    cx.clearStatusLines(chatCtx.S);
    if (chatCtx.S.botBody && !chatCtx.S.fullResponse && !chatCtx.S.fullThinking && (!chatCtx.S._toolCalls || !chatCtx.S._toolCalls.length)) {
      if (!chatCtx.S.botBody.querySelector('.cr-stopped-line')) {
        var stopLine = cx.mk('div', 'cr-stopped-line');
        stopLine.innerHTML = '<span class="cr-stopped-icon">⏹</span><span class="cr-stopped-text">Request stopped by user</span>';
        chatCtx.S.botBody.appendChild(stopLine);
      }
    }
  }
  qb.clearQuestionBanner(chatCtx);
  pm.clearAllPendingControls(chatCtx, '✗ Cancelled');
  setStreaming(chatCtx, false);
  if (window.stopGeneration) window.stopGeneration();
}

export function handleInputPaste(chatCtx, e) {
  var data = e.clipboardData || e.originalEvent?.clipboardData;
  var files = Array.from(data?.files || []);
  if (!files.length) {
    for (var item of data?.items || []) {
      if (item.kind !== 'file') continue;
      var file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) return;
  e.preventDefault();
  return ca.queueFiles(chatCtx, files);
}

export function handleAttachClick(fileInput) {
  fileInput.click();
}

export function handleFileInputChange(chatCtx, event) {
  var fileInput = event.currentTarget;
  var pending = ca.queueFiles(chatCtx, fileInput.files);
  fileInput.value = '';
  return pending;
}

export function handleClearImgClick(chatCtx) {
  chatCtx.pendingImage = null;
  if (chatCtx.previewBox) chatCtx.previewBox.style.display = 'none';
}

function saveBotResponse(chatCtx, S) {
  if (window.VSCODE_API) {
    return;
  }

  if (S.fullResponse || S.fullThinking || S.media || (S._toolCalls && S._toolCalls.length)) {
    var extra = {};
    if (S.sources && S.sources.length) extra.sources = S.sources;
    if (S.fullThinking) {
      extra.thinking = S.fullThinking;
      var thinkingKey = S.thinkingKey || 'reasoning_content';
      extra.thinkingKey = thinkingKey;
      extra[thinkingKey] = S.fullThinking;
    }
    if (S.media) extra.media = S.media;
    if (S._toolCalls && S._toolCalls.length) extra.tool_calls = S._toolCalls;
    var lastMsg = chatCtx.conversation.messages[chatCtx.conversation.messages.length - 1];
    if (lastMsg && lastMsg.role === 'assistant' && lastMsg.content === (S.fullResponse || '')) {
      if (S.fullThinking && !lastMsg.thinking) {
        lastMsg.thinking = S.fullThinking;
        var existingThinkingKey = S.thinkingKey || 'reasoning_content';
        lastMsg.thinkingKey = existingThinkingKey;
        lastMsg[existingThinkingKey] = S.fullThinking;
      }
      if (S.media && !lastMsg.media) lastMsg.media = S.media;
      if (S._toolCalls && S._toolCalls.length) lastMsg.tool_calls = S._toolCalls;
      return;
    }
    if (window.saveConversationMessage) {
      window.saveConversationMessage(chatCtx.convId, 'assistant', S.fullResponse || '', extra);
    } else {
      var newAssistantMsg = {
        role: 'assistant',
        content: S.fullResponse || '',
        thinking: S.fullThinking,
        tool_calls: S._toolCalls,
        timestamp: Date.now()
      };
      if (S.fullThinking) {
        newAssistantMsg.thinkingKey = S.thinkingKey || 'reasoning_content';
        newAssistantMsg[newAssistantMsg.thinkingKey] = S.fullThinking;
      }
      chatCtx.conversation.messages.push(newAssistantMsg);
    }
  }
}

export function stopCurrentChatStream(chatCtx) {
  if (chatCtx.abortCtrl) { chatCtx.abortCtrl.abort(); chatCtx.abortCtrl = null; }
  if (window.VSCODE_API) {
    try {
      window.VSCODE_API.postMessage({ type: 'stopChat', sessionId: chatCtx.convId, conversationId: chatCtx.convId });
    } catch (e) {
      // Intentionally ignore if postMessage is restricted in the current environment
    }
  }
  qb.clearQuestionBanner(chatCtx);
  pm.clearAllPendingControls(chatCtx, '✗ Cancelled');
  setStreaming(chatCtx, false);
  chatCtx.onStreamEnd();
}

function formatErrorMessage(msg) {
  if (!msg) return 'Unknown error occurred while calling model API.';
  var str = String(msg);
  if (str.indexOf('Error: ') === 0) {
    str = str.substring(7);
  }
  var trimmed = str.trim();
  if (trimmed.toLowerCase() === 'terminated' || trimmed.toLowerCase() === 'fetch failed') {
    return 'Connection Terminated Abruptly\n\n' +
      '• Reason: The model API connection was closed prematurely by the server or network.\n' +
      '• Likely Cause: The prompt context size may be too large for the model, or the remote server closed the connection.\n' +
      '• Recommendation: Click "Compact" in the chat toolbar to compress conversation history and reduce token usage, or check your provider connection.';
  }
  return str;
}

function parseContextLimitErrorInfoUI(errMsg) {
  var text = String(errMsg || '');
  var info = { actualTokens: 0, limitTokens: 0 };
  if (!text) return info;
  var actualMatch = text.match(/your messages resulted in (\d[\d,]*) tokens/i) ||
                    text.match(/input token count[^\d]*(\d[\d,]*)/i) ||
                    text.match(/prompt contains (\d[\d,]*) tokens/i) ||
                    text.match(/requested (\d[\d,]*) tokens/i);
  if (actualMatch && actualMatch[1]) {
    info.actualTokens = parseInt(actualMatch[1].replace(/,/g, ''), 10) || 0;
  }
  var limitMatch = text.match(/limit of (\d[\d,]*) tokens/i) ||
                   text.match(/maximum context length is (\d[\d,]*) tokens/i) ||
                   text.match(/max(?:imum)?(?: input)? tokens[^\d]*(\d[\d,]*)/i);
  if (limitMatch && limitMatch[1]) {
    info.limitTokens = parseInt(limitMatch[1].replace(/,/g, ''), 10) || 0;
  }
  return info;
}

function syncErrorContextAndUsage(chatCtx, S, errMsg) {
  if (!chatCtx || !S) return;
  var parsedErr = parseContextLimitErrorInfoUI(errMsg);
  if (parsedErr.actualTokens <= 0 && parsedErr.limitTokens <= 0) return;

  var errUsage = S.sessionUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0 };
  if (parsedErr.limitTokens > 0) {
    errUsage.context_limit = parsedErr.limitTokens;
  }
  S.sessionUsage = errUsage;
  cx.updateUsageDisplay(chatCtx, errUsage);
  if (chatCtx.conversation) {
    chatCtx.conversation.usage = errUsage;
  }
  if (typeof window.updateConversationUsage === 'function' && chatCtx.convId) {
    window.updateConversationUsage(chatCtx.convId, errUsage);
  }
}

function handleStreamError(chatCtx, err, ev) {
  var S = chatCtx.S;
  cb.removeTyping(S.botBody);
  var errMsg = err && err.message ? err.message : String(err || 'Unknown error');
  syncErrorContextAndUsage(chatCtx, S, errMsg);
  var cleanMsg = formatErrorMessage(errMsg);
  var existingErr = S.botBody ? S.botBody.querySelector('.cr-error-line') : null;
  var errorHtml = '<span class="cr-error-icon">' + cx.I.err + '</span><span class="cr-error-text">' + cx.esc(cleanMsg) + '</span>';
  if (existingErr) {
    existingErr.innerHTML = errorHtml;
  } else {
    var errorLine = cx.mk('div', 'cr-error-line');
    errorLine.innerHTML = errorHtml;
    if (S.botBody) S.botBody.appendChild(errorLine);
  }
  if (S && S.botBody) {
    cb.appendBotCopyButton(S.botBody, S.fullResponse || errMsg, Date.now());
    if (!ev?.nonRetryable) cb.appendContinueButton(chatCtx, S.botBody);
  }
  qb.clearQuestionBanner(chatCtx);
  pm.clearAllPendingControls(chatCtx, '✗ Cancelled');
  setStreaming(chatCtx, false);

  if (!ev?.runId && typeof window.saveConversationMessage === 'function') {
    var partialAssistant = {
      error: errMsg
    };
    if (S.fullThinking) {
      partialAssistant.thinking = S.fullThinking;
      partialAssistant.thinkingKey = S.thinkingKey || 'reasoning_content';
    }
    if (S.sources && S.sources.length) partialAssistant.sources = S.sources;
    if (S.media) partialAssistant.media = S.media;
    if (S._toolCalls && S._toolCalls.length) partialAssistant.tool_calls = S._toolCalls;
    window.saveConversationMessage(chatCtx.convId, 'assistant', S.fullResponse || '', partialAssistant);
  }

  try {
    var convTraces = JSON.parse(localStorage.getItem('coderun_traces_' + chatCtx.convId) || '[]');
    if (convTraces.length > 0) {
      var lastT = convTraces[convTraces.length - 1];
      if (lastT.status === 'running') {
        lastT.status = 'failed';
        lastT.error = errMsg;
        if (!lastT.finalResponse) lastT.finalResponse = {};
        lastT.finalResponse.text = errMsg;
        lastT.finalResponse.error = errMsg;
        lastT.completedAt = Date.now();
        lastT.durationMs = lastT.completedAt - lastT.startedAt;
        localStorage.setItem('coderun_traces_' + chatCtx.convId, JSON.stringify(convTraces));
        var tContainer = document.getElementById('traces-area-container');
        if (tContainer && tContainer.style.display !== 'none' && typeof window.renderDashboardTraces === 'function') {
          window.renderDashboardTraces(tContainer);
        }
      }
    }
  } catch (_) {
    console.debug('[CHAT] Webview state write failed:', _);
  }

  cx.scrollBottom(chatCtx.msgList);
}

export function handleActiveChatStream(chatCtx, ev) {
  if (!ev) return;
  if (ev.type === 'run_started') {
    if (ev.sessionId === chatCtx.convId) {
      chatCtx.S.runId = ev.runId;
      chatCtx.syncActions?.(true);
      chatCtx.S.lastEventSequence = 0;
      sc.showCommitState(chatCtx, 'Saving...');
    }
    return;
  }
  if (ev.type === 'usage' && ev.agentType === 'subagent') return;
  if (ev.runId && chatCtx.S.runId && ev.runId !== chatCtx.S.runId) return;
  if (ev.runId && ev.sequence) {
    if (ev.sequence <= (chatCtx.S.lastEventSequence || 0)) return;
    chatCtx.S.lastEventSequence = ev.sequence;
  }
  var isSubagentLifecycle = ev.type === 'subagent_completed' ||
    ev.type === 'subagent_failed' ||
    ev.type === 'subagent_spawned' ||
    ev.type === 'subagent_paused' ||
    ev.type === 'subagent_resumed' ||
    ev.type === 'subagent_stopped' ||
    ev.type === 'requestPermission' ||
    ev.type === 'request_diff' ||
    ev.type === 'ask_question' ||
    ev.type === 'question_resolved' ||
    ev.type === 'trace_updated' ||
    ev.type === 'checkpoints_created' ||
    ev.type === 'subagent_status';

  if (isSubagentLifecycle) {
    var matchesSession = (!ev.sessionId || ev.sessionId === chatCtx.convId) ||
                         (ev.parentSessionId && ev.parentSessionId === chatCtx.convId) ||
                         (ev.rootSessionId && ev.rootSessionId === chatCtx.convId);
    if (!matchesSession) return;
  } else {
    if (ev.agentType === 'subagent' || ev.parentSessionId || (ev.sessionId && ev.sessionId !== chatCtx.convId)) {
      return;
    }
  }
  var S = chatCtx.S;
  var msgList = chatCtx.msgList;
  if (ru.staleUsage(chatCtx, ev)) return;
  // Host runs end with stream_error or stream_end. Intermediate errors can be recovered.
  if ((ev.runId || S.runId) && S.isStreaming && (ev.type === 'agent_error' || ev.type === 'error')) return;
  if (['stream_error', 'stream_end', 'agent_error', 'error'].includes(ev.type) && S.latestRequest?.pending) {
    ru.updateRequestUsage(chatCtx, ev);
    cx.updateUsageDisplay(chatCtx, S.sessionUsage || {});
  }
  if (ev && ev.model) {
    chatCtx.model = ev.model;
    if (window._activeChatCtx === chatCtx) window.currentModel = ev.model;
    if (chatCtx.conversation) chatCtx.conversation.model = ev.model;
  }
  if (ev && ev.message && ev.message.content) {
    lm.logChatEventMeta({ type: 'content_message', message: ev.message });
  }
  if (ev.type === 'stream_end') {
    chatCtx.sentFiles = null;
    chatCtx.sentDraft = null;
    if (ev.runId) sc.showCommitState(chatCtx, ev.committed ? 'Saved' : (ev.stopped ? 'Stopped' : 'Interrupted'));
    // The host commits transcript data. Persist only the final cumulative counters.
    if (ev.runId && S.sessionUsage && typeof window.updateConversationUsage === 'function') {
      window.updateConversationUsage(chatCtx.convId, S.sessionUsage);
    }
    var wasStopped = Boolean(ev.stopped || (chatCtx && chatCtx.isUserStopped));
    finishStream(chatCtx, S, wasStopped);
    pl.appendHistory(S.botBody, ev.completedPlan);
    er.render(S.botBody, ev.completionEvidence, null, { live: !wasStopped });
    setStreaming(chatCtx, false);
    if (!wasStopped && ev.completionEvidence?.taskStatus === 'max_iterations') cb.appendContinueButton(chatCtx, S.botBody);
    chatCtx.onStreamEnd();
    saveBotResponse(chatCtx, S);

    try {
      var endTraces = JSON.parse(localStorage.getItem('coderun_traces_' + chatCtx.convId) || '[]');
      if (endTraces.length > 0) {
        var lastTraceObj = endTraces[endTraces.length - 1];
        if (lastTraceObj.status === 'running') {
          lastTraceObj.status = 'completed';
          lastTraceObj.completedAt = Date.now();
          lastTraceObj.durationMs = lastTraceObj.completedAt - lastTraceObj.startedAt;
          if (!lastTraceObj.finalResponse) lastTraceObj.finalResponse = {};
          lastTraceObj.finalResponse.text = S.fullResponse || lastTraceObj.finalResponse.text || '';
          localStorage.setItem('coderun_traces_' + chatCtx.convId, JSON.stringify(endTraces));
          var endContainer = document.getElementById('traces-area-container');
          if (endContainer && endContainer.style.display !== 'none' && typeof window.renderDashboardTraces === 'function') {
            window.renderDashboardTraces(endContainer);
          }
        }
      }
    } catch (_) {
      console.debug('[CHAT] Webview state write failed:', _);
    }

    if (S._currentCheckpoints && S._currentCheckpoints.length) {
      var lastRow = msgList.querySelector('.cr-row--bot:last-child');
      var lastBody = lastRow ? lastRow.querySelector('.cr-bot-body') : null;
      if (lastBody) {
        ck.appendActionsBar(chatCtx, lastBody, S._currentCheckpoints);
      }
    }
    cx.scrollBottomSmooth(msgList);
    var stillStreaming = false;
    var regEnd = window._chatCtxRegistry || {};
    for (var rKeyEnd in regEnd) {
      if (regEnd[rKeyEnd] && regEnd[rKeyEnd] !== chatCtx && regEnd[rKeyEnd].S && regEnd[rKeyEnd].S.isStreaming) {
        stillStreaming = true;
        break;
      }
    }
    if (!stillStreaming) {
      window.activeChatStreamCallback = null;
    }
    return;
  }
  if (ev.type === 'stream_error' || ev.type === 'agent_error' || ev.type === 'error') {
    if (ev.runId) sc.showCommitState(chatCtx, ev.saveFailed ? 'Save failed' : (ev.stopped ? 'Stopped' : 'Error'));
    ca.restoreRejectedFiles(chatCtx, ev.attachmentRejected);
    var streamErr = ev.error || ev.message;
    handleStreamError(chatCtx, streamErr, ev);
    chatCtx.onStreamError(streamErr);
    var stillStreamingErr = false;
    var regErr = window._chatCtxRegistry || {};
    for (var rKeyErr in regErr) {
      if (regErr[rKeyErr] && regErr[rKeyErr] !== chatCtx && regErr[rKeyErr].S && regErr[rKeyErr].S.isStreaming) {
        stillStreamingErr = true;
        break;
      }
    }
    if (!stillStreamingErr) {
      window.activeChatStreamCallback = null;
    }
    return;
  }
  handleEvent(chatCtx, ev, S);
  if (ev.type !== 'keepalive' && ev.type !== 'usage' && ev.type !== 'context_estimate' && ev.type !== 'chat_history_update') {
    cx.scrollBottomSmooth(msgList);
  }
}

function pumpStream(streamCtx) {
  return streamCtx.reader.read()
    .then(function onReaderChunk(c) { return handleReaderChunk(streamCtx, c); })
    .catch(function onReaderErr(e) { return handleReaderError(streamCtx, e); });
}

function handleReaderChunk(streamCtx, c) {
  if (c.done) {
    if (streamCtx.buf.trim()) {
      try {
        handleEvent(streamCtx.chatCtx, JSON.parse(streamCtx.buf.trim()), streamCtx.S);
      } catch (e) {
        // Intentionally ignore parsing error if chunk is incomplete or malformed JSON
      }
    }
    finishStream(streamCtx.chatCtx, streamCtx.S);
    setStreaming(streamCtx.chatCtx, false);
    streamCtx.onStreamEnd();
    saveBotResponse(streamCtx.chatCtx, streamCtx.S);
    cx.scrollBottomSmooth(streamCtx.msgList);
    return;
  }
  streamCtx.buf += streamCtx.dec.decode(c.value, { stream: true });
  var lines = streamCtx.buf.split('\n');
  streamCtx.buf = lines.pop();
  for (var li = 0; li < lines.length; li++) {
    var line = lines[li].trim();
    if (line) {
      try {
        var ev = JSON.parse(line);
        handleEvent(streamCtx.chatCtx, ev, streamCtx.S);
        cx.scrollBottomSmooth(streamCtx.msgList);
      } catch (e) {
        // Intentionally ignore parsing error for malformed lines in stream
      }
    }
  }
  return pumpStream(streamCtx);
}

function handleReaderError(streamCtx, e) {
  if (e.name !== 'AbortError') {
    handleStreamError(streamCtx.chatCtx, e);
    streamCtx.onStreamError(e);
  }
}

function handleFetchChatResponse(S, msgList, onStreamEnd, onStreamError, chatCtx, res) {
  if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + res.statusText);
  var streamCtx = {
    reader: res.body.getReader(),
    dec: new TextDecoder('utf-8'),
    buf: '',
    S: S,
    msgList: msgList,
    onStreamEnd: onStreamEnd,
    onStreamError: onStreamError,
    chatCtx: chatCtx
  };
  return pumpStream(streamCtx);
}

function handleFetchChatError(onStreamError, chatCtx, e) {
  if (e.name !== 'AbortError') {
    handleStreamError(chatCtx, e);
    onStreamError(e);
  }
}

export function doSend(chatCtx, runRevision) {
  if (chatCtx.modePending) return;
  var S = chatCtx.S;
  var conversation = chatCtx.conversation;
  var msgList = chatCtx.msgList;
  var input = chatCtx.input;
  var sendBtn = chatCtx.sendBtn;
  var previewBox = chatCtx.previewBox;
  var charCount = chatCtx.charCount;
  var model = chatCtx.model;
  var workspace = chatCtx.workspace;
  var baseUrl = chatCtx.baseUrl;
  var onStreamStart = chatCtx.onStreamStart;
  var onStreamEnd = chatCtx.onStreamEnd;
  var onStreamError = chatCtx.onStreamError;

  try {
    var text = input.value;
    if (!text.trim() && !chatCtx.pendingImage && !chatCtx.files?.length) return;
    if (!chatCtx.queuedId && chatCtx.expandCommand?.()) return;
    if (S.isStreaming) return chatCtx.queueDraft?.();

    var currentModel = (window.getDashboardModel ? window.getDashboardModel() : '') || model;
    var currentProvider = (window.getDashboardProvider ? window.getDashboardProvider() : '') || '';
    var currentWorkspace = chatCtx.projectRoot || (window.getDashboardWorkspace ? window.getDashboardWorkspace() : '') || workspace;
    var currentBaseUrl = (window.getDashboardBaseUrl ? window.getDashboardBaseUrl() : '') || baseUrl;

    if (mn.syncChatModel(chatCtx, currentModel, currentProvider, true)) return;
    chatCtx.model = currentModel;
    window.currentModel = currentModel;
    if (conversation) conversation.model = currentModel;

    if (!currentModel) {
      if (window.webviewAlert) {
        window.webviewAlert('Please select a model from the dropdown before sending a message.');
      } else {
        alert('Please select a model from the dropdown before sending a message.');
      }
      return;
    }

    // If scrolled away from the live tail on a windowed chat, jump back to latest before appending a new prompt
    if (conversation && conversation.hasMoreNewer === true && typeof window !== 'undefined' && window.VSCODE_API) {
      var pendingImage = chatCtx.pendingImage;
      var queuedId = chatCtx.queuedId;
      var queuedRole = chatCtx.queuedRole;
      function resumeDoSendAfterJump() {
        if (window._activeChatCtx !== chatCtx || chatCtx.conversation !== conversation ||
            input.value !== text || chatCtx.pendingImage !== pendingImage || conversation.hasMoreNewer) return;
        if (S.isStreaming) return;
        chatCtx.queuedId = queuedId;
        chatCtx.queuedRole = queuedRole;
        try { doSend(chatCtx, runRevision); }
        finally {
          chatCtx.queuedId = null;
          chatCtx.queuedRole = null;
        }
      }
      sw.requestNewerWindowSlice(chatCtx, true, resumeDoSendAfterJump);
      return;
    }

    var payload = ca.prepareAttachments(chatCtx, currentModel, currentProvider);
    if (!payload) return;
    vm.stopDictationOnSend();
    text = payload.text;
    var modelRole = chatCtx.roleCommand && text.includes(chatCtx.roleCommand.fragment.trim()) ? chatCtx.roleCommand.role : undefined;
    chatCtx.roleCommand = null;
    chatCtx.clearContext?.();
    var imageNames = payload.imageNames.length ? payload.imageNames : undefined;
    var images = payload.images.length ? payload.images : undefined;
    var attachments = payload.attachments.length ? payload.attachments : undefined;
    ca.clearAttachments(chatCtx);
    chatCtx.pendingImage = null;
    if (previewBox) previewBox.style.display = 'none';
    input.value = '';
    input.style.height = 'auto';
    if (charCount) charCount.textContent = '0';
    if (sendBtn) sendBtn.classList.remove('cr-send-btn--active');

    if (!conversation.messages) conversation.messages = [];
    if (window.saveConversationMessage) {
      window.saveConversationMessage(chatCtx.convId, 'user', text, {
        queuedId: chatCtx.queuedId,
        images, imageNames, attachments,
        model: currentModel,
        provider: currentProvider
      });
    } else {
      conversation.messages.push({
        msgId: chatCtx.queuedId || undefined,
        role: 'user', 
        content: text, 
        images, imageNames, attachments,
        timestamp: Date.now(),
        model: currentModel,
        provider: currentProvider
      });
    }

    // A retry action is valid only for the last turn of this conversation.
    for (var controls of msgList?.querySelectorAll?.('.cr-continue-container') || []) controls.remove();
    cb.appendUserBubble(msgList, text, images);
    cx.scrollBottom(msgList, true);

    clearStreamTurn(chatCtx);
    S.fullResponse = '';
    S.botBody = cb.appendBotWrapper(msgList);
    hp.bindTurn(S.botBody, hp.lastPrompt(conversation), chatCtx.convId);
    cb.showRequestIndicator(S, currentModel, currentProvider);
    setStreaming(chatCtx, true);
    cx.scrollBottom(msgList, true);

    var useHostAuthoritative = Boolean(
      window.VSCODE &&
      window.VSCODE_API &&
      conversation &&
      (conversation.isWindowed === true || conversation.storageFormat === 'jsonl_v1' || groups.hasProjection(conversation.messages))
    );
    var history = [];
    if (conversation.messages && conversation.messages.length && !useHostAuthoritative) {
      var sliceLen = conversation.messages.length - 1;
      for (var hi = 0; hi < sliceLen; hi++) {
        var m = conversation.messages[hi];
        if (m.turnError) continue;
        var h = { 
          role: m.role, 
          content: m.content || '',
          model: m.model || '',
          provider: m.provider || ''
        };
        var thSend = m.thinking || m.reasoning_content || m.reasoning || m.thought || m.thoughts || m.thinking_content || m.reasoning_text || (m.reasoning_summary && (typeof m.reasoning_summary === 'string' ? m.reasoning_summary : m.reasoning_summary.content)) || null;
        if (thSend) h.thinking = thSend;
        if (m.thinkingKey) h.thinkingKey = m.thinkingKey;
        if (m.signatures) h.signatures = m.signatures;
        if (m.error) h.error = m.error;
        if (m.tool_calls) h.tool_calls = m.tool_calls;
        if (m.tool_call_id) h.tool_call_id = m.tool_call_id;
        if (typeof m.seq === 'number') h.seq = m.seq;
        if (m.msgId) h.msgId = m.msgId;
        if (m.kind) h.kind = m.kind;
        if (m.tool_name) h.tool_name = m.tool_name;
        if (m.result) h.result = m.result;
        if (m.attachments) h.attachments = m.attachments;
        if (m.images?.length) h.images = m.images;
        if (m.image && !h.images) h.images = [m.image];
        history.push(h);
      }
    }

    if (window.VSCODE && window.VSCODE_API) {
      onStreamStart();
      if (!window._chatCtxRegistry) window._chatCtxRegistry = {};
      window._chatCtxRegistry[chatCtx.convId] = chatCtx;
      function routeActiveChatEvent(ev) {
        var targetId = (ev && (ev.rootSessionId || ev.parentSessionId || ev.conversationId || ev.sessionId)) || '';
        var reg = window._chatCtxRegistry || {};
        if (targetId && !reg[targetId]) return;
        var resolvedCtx = reg[targetId] || window._activeChatCtx || chatCtx;
        handleActiveChatStream(resolvedCtx, ev);
      }
      window.activeChatStreamCallback = routeActiveChatEvent;

      var startPayload = {
        type: "startChat",
        runRevision,
        queuedId: chatCtx.queuedId,
        modelRole: chatCtx.queuedRole || modelRole,
        learn: chatCtx.learn,
        workMode: chatCtx.workPicker?.value,
        permissionMode: chatCtx.modePicker?.dataset.current,
        conversationId: chatCtx.convId,
        sessionId: chatCtx.convId,
        message: text,
        promptId: conversation.messages.at(-1)?.msgId,
        uploadAttachments: payload.uploadAttachments,
        shareAttachments: payload.shareAttachments,
        images, imageNames, attachments,
        model: currentModel,
        contextWindow: cx.getModelContextMetadataLimit(currentModel),
        provider: currentProvider,
        history: history,
        historyMode: useHostAuthoritative ? 'host_authoritative' : 'inline',
        compactCheckpoint: (conversation.messages && conversation.messages.length > 0) ? (conversation.compactCheckpoint || null) : null,
        projectRoot: chatCtx.projectRoot,
        workspaceFolder: currentWorkspace
      };

      pl.dismiss(chatCtx);
      window.VSCODE_API.postMessage(startPayload);
      return;
    }

    onStreamStart();
    chatCtx.abortCtrl = new AbortController();

    var body = {
      message: text,
      model: currentModel,
      session_id: chatCtx.convId,
      workspaceFolder: currentWorkspace,
      workspace_folder: currentWorkspace,
      history: history
    };
    if (images) body.images = images;
    if (attachments) body.attachments = attachments;
    body.shareAttachments = payload.shareAttachments;
    body.uploadAttachments = payload.uploadAttachments;

    fetch(currentBaseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
      body: JSON.stringify(body),
      signal: chatCtx.abortCtrl.signal
    })
    .then(function onChatRes(res) { return handleFetchChatResponse(S, msgList, onStreamEnd, onStreamError, chatCtx, res); })
    .catch(function onChatErr(e) { return handleFetchChatError(onStreamError, chatCtx, e); });
  } catch (e) {
    console.error("[CHATSPACE] Error in doSend:", e);
  }
}

export function doContinue(chatCtx) {
  var S = chatCtx.S;
  var conversation = chatCtx.conversation;
  var msgList = chatCtx.msgList;
  var model = chatCtx.model;
  var workspace = chatCtx.workspace;
  var baseUrl = chatCtx.baseUrl;
  var onStreamStart = chatCtx.onStreamStart;
  var onStreamEnd = chatCtx.onStreamEnd;
  var onStreamError = chatCtx.onStreamError;

  try {
    if (S.isStreaming || chatCtx.modePending) return;

    var currentModel = (window.getDashboardModel ? window.getDashboardModel() : '') || model;
    var currentProvider = (window.getDashboardProvider ? window.getDashboardProvider() : '') || '';
    var currentWorkspace = chatCtx.projectRoot || (window.getDashboardWorkspace ? window.getDashboardWorkspace() : '') || workspace;
    var currentBaseUrl = (window.getDashboardBaseUrl ? window.getDashboardBaseUrl() : '') || baseUrl;

    if (mn.syncChatModel(chatCtx, currentModel, currentProvider, true)) return;
    chatCtx.model = currentModel;
    window.currentModel = currentModel;
    if (conversation) conversation.model = currentModel;

    if (!currentModel) {
      if (window.webviewAlert) {
        window.webviewAlert('Please select a model from the dropdown before resuming.');
      } else {
        alert('Please select a model from the dropdown before resuming.');
      }
      return;
    }

    if (conversation.hasMoreNewer && window.VSCODE_API) {
      function resumeContinuation() {
        if (window._activeChatCtx === chatCtx && !conversation.hasMoreNewer) doContinue(chatCtx);
      }
      sw.requestNewerWindowSlice(chatCtx, true, resumeContinuation);
      return;
    }
    if (!conversation.messages) conversation.messages = [];

    var useHostAuthoritative = Boolean(
      window.VSCODE &&
      window.VSCODE_API &&
      conversation &&
      (conversation.isWindowed === true || conversation.storageFormat === 'jsonl_v1' || groups.hasProjection(conversation.messages))
    );

    clearStreamTurn(chatCtx);
    S.fullResponse = '';
    var continuedPrompt = hp.lastPrompt(conversation);
    var trailing = hp.mountedTurn(msgList, continuedPrompt) || cb.findTrailingBotBody(msgList);
    if (trailing?.dataset?.hookPrompt && trailing.dataset.hookPrompt !== continuedPrompt?.msgId) trailing = null;
    S.botBody = trailing || cb.appendBotWrapper(msgList);
    hp.bindTurn(S.botBody, continuedPrompt, chatCtx.convId);
    hp.render(S.botBody, hp.rowsFor(continuedPrompt, chatCtx.convId));
    if (S.botBody && typeof S.botBody.querySelector === 'function') {
      var prevFooter = S.botBody.querySelector('.cr-bot-footer');
      if (prevFooter && prevFooter.parentNode) {
        prevFooter.parentNode.removeChild(prevFooter);
      }
      var prevContinueBtns = S.botBody.querySelector('.cr-continue-container');
      if (prevContinueBtns && prevContinueBtns.parentNode) {
        prevContinueBtns.parentNode.removeChild(prevContinueBtns);
      }
      var prevStoppedTag = S.botBody.querySelector('.cr-stopped-tag');
      if (prevStoppedTag && prevStoppedTag.parentNode) {
        prevStoppedTag.parentNode.removeChild(prevStoppedTag);
      }
    }
    cb.showRequestIndicator(S, currentModel, currentProvider);
    setStreaming(chatCtx, true);
    cx.scrollBottom(msgList, true);

    var history = [];
    if (conversation.messages && conversation.messages.length && !useHostAuthoritative) {
      for (var hi = 0; hi < conversation.messages.length; hi++) {
        var m = conversation.messages[hi];
        if (m.turnError) continue;
        var h = { 
          role: m.role, 
          content: m.content || '',
          model: m.model || '',
          provider: m.provider || ''
        };
        var thCont = m.thinking || m.reasoning_content || m.reasoning || m.thought || m.thoughts || m.thinking_content || m.reasoning_text || (m.reasoning_summary && (typeof m.reasoning_summary === 'string' ? m.reasoning_summary : m.reasoning_summary.content)) || null;
        if (thCont) h.thinking = thCont;
        if (m.thinkingKey) h.thinkingKey = m.thinkingKey;
        if (m.signatures) h.signatures = m.signatures;
        if (m.error) h.error = m.error;
        if (m.tool_calls) h.tool_calls = m.tool_calls;
        if (m.tool_call_id) h.tool_call_id = m.tool_call_id;
        if (typeof m.seq === 'number') h.seq = m.seq;
        if (m.msgId) h.msgId = m.msgId;
        if (m.kind) h.kind = m.kind;
        if (m.tool_name) h.tool_name = m.tool_name;
        if (m.result) h.result = m.result;
        if (m.attachments) h.attachments = m.attachments;
        if (m.images?.length) h.images = m.images;
        if (m.image && !h.images) h.images = [m.image];
        history.push(h);
      }
    }

    if (window.VSCODE && window.VSCODE_API) {
      onStreamStart();
      if (!window._chatCtxRegistry) window._chatCtxRegistry = {};
      window._chatCtxRegistry[chatCtx.convId] = chatCtx;
      function routeActiveChatEvent(ev) {
        var targetId = (ev && (ev.rootSessionId || ev.parentSessionId || ev.conversationId || ev.sessionId)) || '';
        var reg = window._chatCtxRegistry || {};
        if (targetId && !reg[targetId]) return;
        var resolvedCtx = reg[targetId] || window._activeChatCtx || chatCtx;
        handleActiveChatStream(resolvedCtx, ev);
      }
      window.activeChatStreamCallback = routeActiveChatEvent;

      var continuePayload = {
        learn: chatCtx.learn,
        promptId: continuedPrompt?.msgId,
        type: "startChat",
        workMode: chatCtx.workPicker?.value,
        permissionMode: chatCtx.modePicker?.dataset.current,
        conversationId: chatCtx.convId,
        sessionId: chatCtx.convId,
        message: null,
        isContinuation: true,
        image: null,
        model: currentModel,
        contextWindow: cx.getModelContextMetadataLimit(currentModel),
        provider: currentProvider,
        history: history,
        historyMode: useHostAuthoritative ? 'host_authoritative' : 'inline',
        compactCheckpoint: conversation.compactCheckpoint || null,
        projectRoot: chatCtx.projectRoot,
        workspaceFolder: currentWorkspace
      };

      pl.dismiss(chatCtx);
      window.VSCODE_API.postMessage(continuePayload);
      return;
    }

    onStreamStart();
    chatCtx.abortCtrl = new AbortController();

    var body = {
      message: null,
      isContinuation: true,
      model: currentModel,
      session_id: chatCtx.convId,
      workspaceFolder: currentWorkspace,
      workspace_folder: currentWorkspace,
      history: history
    };

    fetch(currentBaseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
      body: JSON.stringify(body),
      signal: chatCtx.abortCtrl.signal
    })
    .then(function onChatRes(res) { return handleFetchChatResponse(S, msgList, onStreamEnd, onStreamError, chatCtx, res); })
    .catch(function onChatErr(e) { return handleFetchChatError(onStreamError, chatCtx, e); });
  } catch (e) {
    console.error("[CHATSPACE] Error in doContinue:", e);
  }
}

// Merge cumulative tool-call snapshots so saved partial calls retain their latest IDs and arguments.
function mergeStreamingToolCallSnapshots(targetCalls, incomingCalls) {
  if (!Array.isArray(targetCalls) || !Array.isArray(incomingCalls)) return targetCalls;
  for (var incomingIndex = 0; incomingIndex < incomingCalls.length; incomingIndex++) {
    var incoming = incomingCalls[incomingIndex];
    if (!incoming || typeof incoming !== 'object') continue;
    var match = null;
    for (var targetIndex = 0; targetIndex < targetCalls.length; targetIndex++) {
      var candidate = targetCalls[targetIndex];
      if (!candidate) continue;
      var sameIndex = typeof incoming.index === 'number' &&
        typeof candidate.index === 'number' &&
        incoming.index === candidate.index;
      var sameId = incoming.id && candidate.id === incoming.id;
      if (sameId || (sameIndex && (!incoming.id || !candidate.id))) {
        match = candidate;
        break;
      }
    }

    var incomingFunction = incoming.function || {};
    var incomingArgs = incomingFunction.arguments !== undefined
      ? incomingFunction.arguments
      : incoming.arguments;
    if (!match) {
      var initialArgs = typeof incomingArgs === 'string'
        ? incomingArgs
        : (incomingArgs == null ? '' : JSON.stringify(incomingArgs));
      var createdCall = {
        index: incoming.index,
        id: incoming.id || '',
        type: incoming.type || 'function',
        function: {
          name: incomingFunction.name || incoming.name || '',
          arguments: initialArgs
        }
      };
      if (incoming.thoughtSignature) createdCall.thoughtSignature = incoming.thoughtSignature;
      if (incoming.extra_content) createdCall.extra_content = incoming.extra_content;
      targetCalls.push(createdCall);
      continue;
    }

    if (typeof incoming.index === 'number') match.index = incoming.index;
    if (incoming.id) match.id = incoming.id;
    if (incoming.type) match.type = incoming.type;
    if (incoming.thoughtSignature) match.thoughtSignature = incoming.thoughtSignature;
    if (incoming.extra_content) match.extra_content = incoming.extra_content;
    if (!match.function || typeof match.function !== 'object') match.function = {};
    var incomingName = incomingFunction.name || incoming.name;
    if (incomingName) match.function.name = incomingName;
    if (incomingArgs !== undefined && incomingArgs !== null) {
      match.function.arguments = typeof incomingArgs === 'string'
        ? incomingArgs
        : JSON.stringify(incomingArgs);
    }
  }
  return targetCalls;
}

export function handleEvent(chatCtx, ev, S) {
  if (!ev) return;
  lm.logChatEventMeta(ev);
  groups.boundary(S, ev);

  if (ev.message && typeof ev.message === 'object' && !Array.isArray(ev.message)) {
    var msg = ev.message;
    if (msg.thinking) {
      if (msg.thinkingKey && !S.thinkingKey) {
        S.thinkingKey = msg.thinkingKey;
      }
      cb.ensureThinkBlock(S);
      var chunk = msg.thinking;
      S.thinkText += chunk;
      S.iterationThinking += chunk;
      S.fullThinking += chunk;
      if (S.thinkPre) {
        sp.scheduleThinkingPaint(S.thinkPre, S.thinkText);
      }
    }
    if (msg.content) {
      cb.removeCallingIndicator(S);
      var hasVisibleContent = typeof msg.content === 'string' && msg.content.trim().length > 0;
      if (hasVisibleContent) {
        cb.closeThinkBlock(S);
      }
      cb.removeTyping(S.botBody);
      if (!S.contentDiv) { S.contentDiv = cb.appendContentBlock(S.botBody); S.contentText = ''; }
      if (msg.media?.type === 'image') S.contentDiv.classList.add('cr-image-arrival');
      S.contentText += msg.content;
      S.fullResponse += msg.content;
      cx.scheduleContentRender(S, chatCtx.msgList);
    }
    if (msg.media && !S.media) {
      S.media = msg.media;
    }
    if (msg.tool_calls && msg.tool_calls.length) {
      cb.removeCallingIndicator(S);
      cb.removeTyping(S.botBody);
      cb.closeThinkBlock(S);
      cx.closeCurrentContentBlock(S);
      mergeStreamingToolCallSnapshots(S._toolCalls, msg.tool_calls);
      for (var tci = 0; tci < msg.tool_calls.length; tci++) {
        var tc = msg.tool_calls[tci];
        var toolName = (tc.function && tc.function.name) || tc.name || '';
        if (!toolName || groups.settled(S, tc.id)) continue;
        if (toolName === 'run_terminal') {
          var toolArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
          var toolId = tc.id || '';
          var toolIndex = tc.index;
          tr.reuseOrCreateTerminalCard(S, chatCtx.msgList, toolName, toolArgs, toolId, toolIndex);
          continue;
        }
        var toolArgs = (tc.function && tc.function.arguments) || tc.arguments || {};
        var toolId = tc.id || '';
        var toolIndex = tc.index;
        tx.reuseOrCreateToolCard(S, chatCtx.msgList, toolName, toolArgs, toolId, toolIndex);
      }
    }
    return;
  }

  if (ev.type) {
    switch (ev.type) {
      case 'media_generated': {
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        if (!S.media) {
          S.media = {
            type: ev.mediaType || 'image',
            filePath: ev.filePath,
            webviewUri: ev.webviewUri,
            filename: ev.filename,
            model: ev.model
          };
        }
        break;
      }
      case 'plan_created':
      case 'plan_updated': {
          // The host sends the complete accepted checklist, including replacement plans.
          chatCtx.conversation.plan = ev.plan;
          td.renderTodos(chatCtx, chatCtx.conversation.plan);
          if (!ev.runId && window.saveConversationMessageBatch) {
            window.saveConversationMessageBatch(chatCtx.convId, null, chatCtx.conversation.plan);
          }
        break;
      }
      case 'chat_history_update': {
        lm.logHistoryUpdateMeta(ev.messages);
        if (ev.hostDelta) {
          ad.applyTurnDelta(chatCtx, ev);
          if (ev.steering) appendSteering(chatCtx, ev);
          break;
        }
        if (ev.messages && ev.messages.length) {
          if (window.saveConversationMessageBatch) {
            window.saveConversationMessageBatch(chatCtx.convId, ev.messages, ev.plan);
          }
        }
        break;
      }
      case 'thinking': {
        if (ev.thinkingKey && !S.thinkingKey) {
          S.thinkingKey = ev.thinkingKey;
        }
        cb.ensureThinkBlock(S);
        var chunk = ev.content || '';
        S.thinkText += chunk;
        S.iterationThinking += chunk;
        S.fullThinking += chunk;
        if (S.thinkPre) {
          sp.scheduleThinkingPaint(S.thinkPre, S.thinkText);
        }
        break;
      }
      case 'thinking_complete': {
        if (S.thinkBlock) {
          var fullThink = ev.thinking || ev.full_thinking || ev.content || ev.full_content || S.thinkText;
          if (fullThink && S.thinkPre) {
            sp.scheduleThinkingPaint(S.thinkPre, fullThink);
          }
          cb.closeThinkBlock(S);
        }
        break;
      }
      case 'content': {
        cb.removeCallingIndicator(S);
        var hasVisibleContent2 = typeof ev.content === 'string' && ev.content.trim().length > 0;
        if (hasVisibleContent2) {
          cb.closeThinkBlock(S);
        }
        cb.removeTyping(S.botBody);
        if (!S.contentDiv) { S.contentDiv = cb.appendContentBlock(S.botBody); S.contentText = ''; }
        S.contentText += (ev.content || '');
        S.fullResponse += (ev.content || '');
        cx.scheduleContentRender(S, chatCtx.msgList);
        break;
      }
      case 'ask_question': {
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        qb.renderQuestionBanner(chatCtx, ev);
        cx.closeCurrentContentBlock(S);
        break;
      }
      case 'question_resolved': {
        if (ev.id) qb.clearQuestionBanner(chatCtx, ev.id);
        break;
      }
      case 'requestPermission': {
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        if (ev.autoResolved) {
          var autoArgs = ev.arguments || {};
          var autoCard = (ev.id && S.toolCards[ev.id]) || tx.findPendingCardByToolName(S, ev.tool, ev.id);
          groups.approval(autoCard?._toolEntry, false, ev.decision === 'allow' ? 'auto-allow' : 'auto-deny');
          var autoBody = autoCard?.querySelector('.cr-tool-card-body') || autoCard?.querySelector('.cr-terminal-container');
          if (autoBody && !autoBody.querySelector('.cr-permission-section')) up.renderUnifiedPermissionCard(chatCtx, autoBody, {
            id: ev.id,
            tool: ev.tool,
            target: tx.getToolSubtitle(ev.tool, autoArgs),
            args: autoArgs,
            decision: ev.decision === 'allow' ? 'auto-allow' : 'auto-deny',
            autoResolved: true,
            subagentName: ev.subagentName || null,
            subagentRole: ev.subagentRole || null
          }, {
            isEmbedded: true
          });
        } else {
          var permArgs = ev.arguments || {};
          if (ev.subagentName) {
            permArgs._subagentName = ev.subagentName;
            permArgs._subagentRole = ev.subagentRole || 'subagent';
          }
          pm.appendPermissionRequestBlock(chatCtx, S.botBody, ev.tool, permArgs, ev.id, ev.sessionId || chatCtx.convId, ev.requestId);
          pm.updateAgentControlsPanel(chatCtx);
        }
        cx.closeCurrentContentBlock(S);
        break;
      }
      case 'tool_call': {
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        cb.closeThinkBlock(S);
        var toolId = ev.id || 'tool_' + (++S._toolIdCounter);
        var toolName = ev.tool || '';
        var toolArgs = ev.args || {};
        var toolIndex = ev.index;
        if (groups.settled(S, toolId)) break;

        if (toolName === 'run_terminal') {
          S.startingTerminal = tr.reuseOrCreateTerminalCard(S, chatCtx.msgList, toolName, toolArgs, toolId, toolIndex);
          cb.closeThinkBlock(S);
          cx.closeCurrentContentBlock(S);
        } else {
          var card = tx.reuseOrCreateToolCard(S, chatCtx.msgList, toolName, toolArgs, toolId, toolIndex);
          if (card) {
            S.toolCallBlocks[ev.id || card.dataset.cardKey || ('tool_' + S._toolIdCounter)] = card;
          }
          cb.closeThinkBlock(S);
          cx.closeCurrentContentBlock(S);
        }
        break;
      }
      case 'action': {
        cb.removeTyping(S.botBody);
        var action = ev.action;
        if (groups.settled(S, ev.toolCallId)) break;
        if (action === 'run_terminal') {
          var termCard = tx.findPendingCardByToolName(S, 'run_terminal', ev.toolCallId) || tx.findPendingCardByToolName(S, 'run_terminal');
          if (termCard) {
            var statusEl = termCard.querySelector('.cr-tool-card-status');
            if (statusEl) statusEl.textContent = 'Pending';
            if (ev.toolCallId) S.toolCards[ev.toolCallId] = termCard;
          }
          break;
        }
        var actionMsg = ev.message || '';
        var pendingCard = null;
        if (ev.toolCallId && S.toolCards[ev.toolCallId]) {
          pendingCard = S.toolCards[ev.toolCallId];
        }
        if (!pendingCard) {
          pendingCard = tx.findPendingCardByToolName(S, action, ev.toolCallId) || tx.findPendingCardByToolName(S, action);
          if (pendingCard && ev.toolCallId) {
            S.toolCards[ev.toolCallId] = pendingCard;
          }
        }
        if (!pendingCard) {
          cx.closeCurrentContentBlock(S);
          var actionKey = action + '_action_' + (++S._toolIdCounter);
          S.toolCards[actionKey] = tx.appendToolCard(S, chatCtx.msgList, S.botBody, actionKey, action, {}, 'running');
          S._toolQueue.push({ key: actionKey, toolName: action, id: actionKey });
          var createdCard = S.toolCards[actionKey];
          if (createdCard) {
            tx.appendToolAction(chatCtx, createdCard, action, actionMsg, 'started');
            if (ev.toolCallId) {
              createdCard.dataset.toolCallId = ev.toolCallId;
              S.toolCards[ev.toolCallId] = createdCard;
            }
          }
        } else {
          tx.appendToolAction(chatCtx, pendingCard, action, actionMsg, 'started');
        }
        break;
      }
      case 'tool_result': {
        cb.removeTyping(S.botBody);
        var settledEntry = groups.settled(S, ev.toolCallId);
        if (settledEntry) {
          if (ev.checkpoint_id) {
            settledEntry.undo = { id: ev.checkpoint_id, path: ev.file_path || ev.folder_path || '', session: chatCtx.convId };
          }
          break;
        }
        var resTool = ev.tool || ev.tool_name || '';
        if (!resTool) {
          if (ev.toolCallId && S.toolCards[ev.toolCallId] && S.toolCards[ev.toolCallId].dataset && S.toolCards[ev.toolCallId].dataset.toolName) {
            resTool = S.toolCards[ev.toolCallId].dataset.toolName;
          } else {
            var lastP = tx.getLastPendingCard(S);
            if (lastP && lastP.dataset && lastP.dataset.toolName) {
              resTool = lastP.dataset.toolName;
            }
          }
        }
        if (!resTool) break;
        var resStatus = tx.resolveUiToolOutcomeStatus(ev);
        var resSuccess = resStatus === 'success';

        if (ev.questionId && ['ask_question', 'ask_user', 'ask_user_question'].includes(resTool)) {
          qb.clearQuestionBanner(chatCtx, ev.questionId);
        }
        if (ev.toolCallId) {
          var permSettlement = resStatus === 'denied'
            ? '✗ Denied'
            : (resSuccess ? '✓ Allowed' : '✗ Timed out / Denied');
          pm.settlePendingPermissionById(chatCtx, ev.toolCallId, permSettlement, ev.sessionId || chatCtx.convId, ev.permissionRecord?.decision);
        }
        
        if (resTool === 'run_terminal') {
          var termCardToUpdate = S._terminalCards?.[ev.task_id || ev.taskId || ev.terminalId] || null;
          if (ev.toolCallId && S.toolCards[ev.toolCallId]) {
            termCardToUpdate = S.toolCards[ev.toolCallId];
          }
          if (!termCardToUpdate) {
            var termCards = S.botBody ? S.botBody.querySelectorAll('.cr-terminal-details') : [];
            for (var slot = termCards.length - 1; slot >= 0; slot--) {
              if (ev.toolCallId && termCards[slot].dataset.toolCallId !== ev.toolCallId) continue;
              termCardToUpdate = termCards[slot];
              break;
            }
          }
          if (termCardToUpdate === S.startingTerminal) S.startingTerminal = null;
          if (!termCardToUpdate && S.botBody) {
            termCardToUpdate = tr.appendTerminalCard(S, chatCtx.msgList, S.botBody, ev.toolCallId || 'terminal_result', resTool, ev.args || {}, resStatus, ev);
            if (ev.toolCallId) {
              termCardToUpdate.dataset.toolCallId = ev.toolCallId;
              S.toolCards[ev.toolCallId] = termCardToUpdate;
            }
          }
          if (termCardToUpdate) {
            var bgRunningStatus = resStatus;
            if (resSuccess && ev.exit_code == null && ev.exitCode == null) {
              if (ev.waiting_for_input || ev.status === 'waiting_for_input') bgRunningStatus = 'waiting';
              else if (ev.status === 'running' || ev.status === 'submitted_to_terminal') bgRunningStatus = 'running';
            }
            var resBgTaskId = ev.task_id || ev.taskId || '';
            if (resBgTaskId) {
              termCardToUpdate.dataset.taskId = resBgTaskId;
              S._terminalCards[resBgTaskId] = termCardToUpdate;
            }
            tr.updateTerminalCardResult(termCardToUpdate, bgRunningStatus, ev);
            tr.setTerminalCardStatus(termCardToUpdate, bgRunningStatus, ev.exitCode ?? ev.exit_code ?? null, ev.durationMs ?? ev.duration_ms ?? 0, ev);
          }
          break;
        }
        
        var cardToUpdate = null;
        if (ev.toolCallId && S.toolCards[ev.toolCallId]) {
          cardToUpdate = S.toolCards[ev.toolCallId];
        }
        if (!cardToUpdate) {
          cardToUpdate = tx.findPendingCardByToolName(S, resTool, ev.toolCallId) || tx.findPendingCardByToolName(S, resTool);
          if (cardToUpdate && ev.toolCallId) {
            S.toolCards[ev.toolCallId] = cardToUpdate;
          }
        }
        if (!cardToUpdate && ev.toolCallId) {
          var idxKey = resTool + '_toolCall_' + ev.toolCallId;
          if (S.toolCards[idxKey]) {
            cardToUpdate = S.toolCards[idxKey];
          }
        }
        if (!cardToUpdate && resTool === 'generate_image') {
          for (var tk in S.toolCards) {
            if (Object.prototype.hasOwnProperty.call(S.toolCards, tk)) {
              var tcCand = S.toolCards[tk];
              if (tcCand && tcCand.dataset && !cx.isTerminalCardStatus(tcCand.dataset.status)) {
                if (tk.indexOf('Generating image') === 0 || (tcCand.dataset.toolName && tcCand.dataset.toolName.indexOf('Generating image') === 0)) {
                  cardToUpdate = tcCand;
                  break;
                }
              }
            }
          }
        }
        if (!cardToUpdate && S.botBody) {
          var domCards = S.botBody.querySelectorAll('.cr-tool-card');
          for (var dci = domCards.length - 1; dci >= 0; dci--) {
            var cand = domCards[dci];
            if (cand && cand.dataset && !cx.isTerminalCardStatus(cand.dataset.status)) {
              var cName = (cand.dataset.toolName || '').toLowerCase();
              var rName = (resTool || '').toLowerCase();
              if (ev.toolCallId && cand.dataset.toolCallId && ev.toolCallId !== cand.dataset.toolCallId) continue;
              if (cName === rName ||
                  (rName === 'generate_image' && (cName.indexOf('generating image') === 0 || cName.indexOf('image') !== -1)) ||
                  (rName === 'generate_video' && (cName.indexOf('generating video') === 0 || cName.indexOf('video') !== -1)) ||
                  cName.indexOf(rName) !== -1 || rName.indexOf(cName) !== -1) {
                cardToUpdate = cand;
                if (ev.toolCallId) S.toolCards[ev.toolCallId] = cardToUpdate;
                break;
              }
            }
          }
        }
        
        var updated = false;
        if (cardToUpdate) {
          if (chatCtx.pendingDiffs?.size) {
            for (var review of cardToUpdate.querySelectorAll('.cr-diff-card[data-diff-status="pending"]')) {
              var decision = ev.diffSnapshot;
              for (var file of decision?.files || []) {
                if (file.diffId === review.dataset.diffId) decision = file;
              }
              df.setDiffCardStatus(review, decision?.partial ? 'partial' : decision?.status || (ev.rejected ? 'rejected' : 'interrupted'));
            }
            pm.updateAgentControlsPanel(chatCtx);
          }
          tx.updateToolCard(chatCtx, cardToUpdate, resStatus, ev);
          cardToUpdate.dataset.status = resStatus;
          updated = true;
          if (ev.checkpoint_id) {
            var targetPath = ev.file_path || ev.folder_path || '';
            var actionLabel = '';
            if (resTool === 'create_folder') actionLabel = 'Created: ' + targetPath;
            else if (resTool === 'delete_folder') actionLabel = 'Deleted: ' + targetPath;
            else if (resTool === 'delete_file') actionLabel = 'Deleted: ' + targetPath;
            else if (resTool === 'write_file') actionLabel = (ev.is_new_file || !ev.existed) ? ('Created: ' + targetPath) : ('Write: ' + targetPath);
            else if (resTool === 'edit_file') actionLabel = 'Edit: ' + targetPath;
            else if (resTool === 'patch_file') actionLabel = 'Patches: ' + targetPath;
            else actionLabel = 'Edit: ' + targetPath;
            ck.appendCheckpointUndoForCard(cardToUpdate, ev.checkpoint_id, targetPath, actionLabel, ev.sessionId || (ev.args && ev.args.sessionId) || chatCtx.convId);
            if (targetPath && ev.checkpoint_id) {
              ck.setSubagentDiffCheckpoint(ev.sessionId || chatCtx.convId, targetPath, ev.checkpoint_id);
            }
          }
        } else {
          var domCards = S.botBody ? S.botBody.querySelectorAll('.cr-tool-card') : [];
          for (var di = domCards.length - 1; di >= 0; di--) {
            var dc = domCards[di];
            if (dc && dc.dataset && dc.dataset.toolName === resTool) {
              var matchTarget = ev.toolCallId ? ev.toolCallId === dc.dataset.toolCallId : !cx.isTerminalCardStatus(dc.dataset.status);
              if (resTool === 'subagent_response' || resTool === 'spawn_subagent' || resTool === 'wait_for_subagent') {
                var rawSub = (ev.args && (ev.args.id || ev.args.agentId || ev.args.subagent_id)) || (ev.result && (ev.result.id || ev.result.agentId || ev.result.subagent_id)) || '';
                if (rawSub && dc.dataset.subagentId && dc.dataset.subagentId !== rawSub) {
                  matchTarget = false;
                }
              }
              if (matchTarget) {
                tx.updateToolCard(chatCtx, dc, resStatus, ev);
                dc.dataset.status = resStatus;
                updated = true;
                if (ev.checkpoint_id) {
                  var targetPath2 = ev.file_path || ev.folder_path || '';
                  var actionLabel2 = '';
                  if (resTool === 'create_folder') actionLabel2 = 'Created: ' + targetPath2;
                  else if (resTool === 'delete_folder') actionLabel2 = 'Deleted: ' + targetPath2;
                  else if (resTool === 'delete_file') actionLabel2 = 'Deleted: ' + targetPath2;
                  else if (resTool === 'write_file') actionLabel2 = (ev.is_new_file || !ev.existed) ? ('Created: ' + targetPath2) : ('Write: ' + targetPath2);
                  else if (resTool === 'edit_file') actionLabel2 = 'Edit: ' + targetPath2;
                  else if (resTool === 'patch_file') actionLabel2 = 'Patches: ' + targetPath2;
                  else actionLabel2 = 'Edit: ' + targetPath2;
                  ck.appendCheckpointUndoForCard(dc, ev.checkpoint_id, targetPath2, actionLabel2, ev.sessionId || (ev.args && ev.args.sessionId) || chatCtx.convId);
                  if (targetPath2 && ev.checkpoint_id) {
                    ck.setSubagentDiffCheckpoint(ev.sessionId || chatCtx.convId, targetPath2, ev.checkpoint_id);
                  }
                }
                break;
              }
            }
          }
        }
        if (!updated && ev.checkpoint_id) {
          var targetPathD = ev.file_path || ev.folder_path || '';
          var normTargetD = String(targetPathD).replace(/\\/g, '/').toLowerCase();
          var searchRootD = S.botBody || chatCtx.msgList;
          var domDiffCardsD = searchRootD ? searchRootD.querySelectorAll('.cr-diff-card') : [];
          for (var dcd = domDiffCardsD.length - 1; dcd >= 0; dcd--) {
            var dcEl = domDiffCardsD[dcd];
            var cardFileD = String(dcEl.dataset.filePath || '').replace(/\\/g, '/').toLowerCase();
            var hasUndoD = dcEl.nextElementSibling && dcEl.nextElementSibling.classList && dcEl.nextElementSibling.classList.contains('cr-tool-undo-bar');
            if (!hasUndoD) {
              if (cardFileD && normTargetD && (cardFileD === normTargetD || normTargetD.endsWith(cardFileD) || cardFileD.endsWith(normTargetD))) {
                var dLabel = '';
                if (resTool === 'create_folder') dLabel = 'Created: ' + targetPathD;
                else if (resTool === 'delete_folder') dLabel = 'Deleted: ' + targetPathD;
                else if (resTool === 'delete_file') dLabel = 'Deleted: ' + targetPathD;
                else if (resTool === 'write_file') dLabel = (ev.is_new_file || !ev.existed) ? ('Created: ' + targetPathD) : ('Write: ' + targetPathD);
                else if (resTool === 'edit_file') dLabel = 'Edit: ' + targetPathD;
                else if (resTool === 'patch_file') dLabel = 'Patches: ' + targetPathD;
                else dLabel = 'Edit: ' + targetPathD;
                ck.appendCheckpointUndoForCard(dcEl, ev.checkpoint_id, targetPathD, dLabel, ev.sessionId || (ev.args && ev.args.sessionId) || chatCtx.convId);
                ck.setSubagentDiffCheckpoint(ev.sessionId || chatCtx.convId, targetPathD, ev.checkpoint_id);
                updated = true;
                break;
              }
            }
          }
        }
        if (!updated) {
          cx.closeCurrentContentBlock(S);
          var fallbackKey = (resTool === 'subagent_response') ? (ev.tool_call_id || 'subagent_response_' + ((ev.args && (ev.args.id || ev.args.agentId)) || Date.now())) : ('tr_' + Date.now());
          var addedCard = tx.appendToolCard(S, chatCtx.msgList, S.botBody, fallbackKey, resTool, ev.args || {}, resStatus, ev);
          if (addedCard && ev.toolCallId) {
            addedCard.dataset.toolCallId = ev.toolCallId;
            S.toolCards[ev.toolCallId] = addedCard;
          }
          if (addedCard && (ev.args || ev.result)) {
            var sId = (ev.args && (ev.args.id || ev.args.agentId || ev.args.subagent_id)) || (ev.result && (ev.result.id || ev.result.agentId || ev.result.subagent_id)) || '';
            if (sId) addedCard.dataset.subagentId = sId;
          }
          if (addedCard && ev.checkpoint_id) {
            var targetPathA = ev.file_path || ev.folder_path || '';
            var actionLabelA = '';
            if (resTool === 'create_folder') actionLabelA = 'Created: ' + targetPathA;
            else if (resTool === 'delete_folder') actionLabelA = 'Deleted: ' + targetPathA;
            else if (resTool === 'delete_file') actionLabelA = 'Deleted: ' + targetPathA;
            else if (resTool === 'write_file') actionLabelA = (ev.is_new_file || !ev.existed) ? ('Created: ' + targetPathA) : ('Write: ' + targetPathA);
            else if (resTool === 'edit_file') actionLabelA = 'Edit: ' + targetPathA;
            else if (resTool === 'patch_file') actionLabelA = 'Patches: ' + targetPathA;
            else actionLabelA = 'Edit: ' + targetPathA;
            ck.appendCheckpointUndoForCard(addedCard, ev.checkpoint_id, targetPathA, actionLabelA, ev.sessionId || (ev.args && ev.args.sessionId) || chatCtx.convId);
            if (targetPathA && ev.checkpoint_id) {
              ck.setSubagentDiffCheckpoint(ev.sessionId || chatCtx.convId, targetPathA, ev.checkpoint_id);
            }
          }
        }
        cx.closeCurrentContentBlock(S);
        break;
      }
      case 'subagent_completed':
      case 'subagent_failed':
      case 'subagent_stopped': {
        var targetId = ev.subagent_id || ev.agentId || ev.id || '';
        var subStatus = ev.type === 'subagent_completed'
          ? 'completed'
          : (ev.type === 'subagent_stopped' ? 'stopped' : 'failed');
        var subRes = ev.result || {};
        var outcomeStatus = subRes.status || ev.status;
        if (['cancelled', 'interrupted', 'max_iterations'].includes(outcomeStatus)) subStatus = outcomeStatus;
        var subRole = ev.role || subRes.role || 'coder';
        var subName = ev.name || subRes.name || targetId;
        var subOutput = (subRes && (subRes.summary || subRes.output || subRes.content)) || (ev.error && (ev.error.message || String(ev.error))) || '';
        if (!subOutput && subRes && subRes.finalResponse) {
          subOutput = typeof subRes.finalResponse === 'string' ? subRes.finalResponse : (subRes.finalResponse.text || '');
        }

        var candidateIds = [];
        if (ev.subagent_id) candidateIds.push(ev.subagent_id);
        if (ev.agentId) candidateIds.push(ev.agentId);
        if (ev.id) candidateIds.push(ev.id);
        if (subRes.subagent_id) candidateIds.push(subRes.subagent_id);
        if (subRes.agentId) candidateIds.push(subRes.agentId);
        if (subRes.id) candidateIds.push(subRes.id);
        if (targetId && candidateIds.indexOf(targetId) === -1) candidateIds.push(targetId);

        if (chatCtx.runningSubagents) {
          for (var rk in chatCtx.runningSubagents) {
            if (Object.prototype.hasOwnProperty.call(chatCtx.runningSubagents, rk)) {
              if (candidateIds.indexOf(rk) !== -1) {
                delete chatCtx.runningSubagents[rk];
              }
            }
          }
          td.updateRunningSubagentsPanel(chatCtx);
        }

        var allCards = Array.from(chatCtx.msgList?.querySelectorAll('.cr-tool-card') || []);
        var knownCards = new Set(allCards);
        for (var registered of Object.values(S.toolCards || {})) {
          if (registered?._toolEntry && !knownCards.has(registered)) {
            knownCards.add(registered);
            allCards.push(registered);
          }
        }

        // Settle all matching spawn_subagent / resume_subagent cards regardless of execution mode
        for (var cIdx2 = allCards.length - 1; cIdx2 >= 0; cIdx2--) {
          var cEl2 = allCards[cIdx2];
          var cTool2 = cEl2.dataset.toolName;
          if (cTool2 === 'spawn_subagent' || cTool2 === 'resume_subagent') {
            var cSubId2 = cEl2.dataset.subagentId;
            for (var cdI2 = 0; cdI2 < candidateIds.length; cdI2++) {
              if (cSubId2 && cSubId2 === candidateIds[cdI2]) {
                var isLaunchWait = cEl2.dataset.execution === 'wait';
                tx.updateToolCard(chatCtx, cEl2, subStatus, isLaunchWait ? {
                  agentId: targetId,
                  subagent_id: targetId,
                  name: subName,
                  role: subRole,
                  status: subStatus,
                  output: subOutput,
                  summary: subOutput,
                  result: subRes,
                  error: ev.error
                } : null);
                break;
              }
            }
          }
        }

        // Update matching spawn_subagent / resume_subagent entries in local conversation messages
        if (chatCtx.conversation && Array.isArray(chatCtx.conversation.messages)) {
          for (var smi = chatCtx.conversation.messages.length - 1; smi >= 0; smi--) {
            var sMsg = chatCtx.conversation.messages[smi];
            if (!sMsg || sMsg.role !== 'tool') continue;
            if (sMsg.tool_name !== 'spawn_subagent' && sMsg.tool_name !== 'resume_subagent') continue;
            var sMsgId = (sMsg.result && (sMsg.result.agentId || sMsg.result.subagent_id || sMsg.result.id)) ||
              (sMsg.args && (sMsg.args.agentId || sMsg.args.subagent_id || sMsg.args.id)) || '';
            if (!sMsgId) continue;
            var matchedLaunchMsg = false;
            for (var smc = 0; smc < candidateIds.length; smc++) {
              if (sMsgId === candidateIds[smc]) {
                matchedLaunchMsg = true;
                break;
              }
            }
            if (matchedLaunchMsg && sMsg.result && typeof sMsg.result === 'object') {
              if (['completed', 'failed', 'stopped', 'cancelled', 'interrupted', 'max_iterations'].includes(sMsg.result.status)) continue;
              sMsg.result.status = subStatus;
              sMsg.result.success = subStatus === 'completed';
            }
          }
        }

        if (ev.type === 'subagent_stopped') {
          if (!ev.runId && window.saveConversationMessageBatch && chatCtx.conversation) {
            window.saveConversationMessageBatch(chatCtx.convId, chatCtx.conversation.messages, chatCtx.conversation.plan);
          }
          break;
        }

        var responseCardExists = false;

        for (var cIdx = allCards.length - 1; cIdx >= 0; cIdx--) {
          var cEl = allCards[cIdx];
          var cSubId = cEl.dataset.subagentId;
          var cToolName = cEl.dataset.toolName;
          if (cToolName === 'spawn_subagent' && candidateIds.includes(cSubId)) break;
          if (cToolName === 'subagent_response' && cSubId) {
            for (var cdI = 0; cdI < candidateIds.length; cdI++) {
              var cId = candidateIds[cdI];
              if (cSubId === cId && (!cEl.dataset.childSession || !ev.subagentSessionId || cEl.dataset.childSession === ev.subagentSessionId)) {
                responseCardExists = true;
                tx.updateToolCard(chatCtx, cEl, subStatus, {
                  agentId: targetId,
                  subagent_id: targetId,
                  name: subName,
                  role: subRole,
                  status: subStatus,
                  output: subOutput,
                  summary: subOutput,
                  result: subRes,
                  error: ev.error
                });
                break;
              }
            }
            if (responseCardExists) break;
          }
        }

        if (!responseCardExists) {
          cx.closeCurrentContentBlock(S);
          var subCardKey = subRes.responseCallId || 'subagent_response_' + (ev.subagentSessionId || targetId);
          var subArgs = (ev.args) || (subRes && subRes.args) || {
            id: targetId,
            name: subName,
            role: subRole,
            task: ev.task || (subRes && subRes.task) || '',
            execution: 'sync'
          };
          if (!subArgs.id) subArgs.id = targetId;
          if (!subArgs.name) subArgs.name = subName;
          if (!subArgs.role) subArgs.role = subRole;
          if (!subArgs.task && (ev.task || (subRes && subRes.task))) subArgs.task = ev.task || (subRes && subRes.task);
          if (!subArgs.execution) subArgs.execution = 'sync';

          var targetBody = (S && S.botBody) ? S.botBody : null;
          if (!targetBody && chatCtx.msgList) {
            var botWrappers = chatCtx.msgList.querySelectorAll('.cr-bot-body');
            if (botWrappers.length > 0) {
              targetBody = botWrappers[botWrappers.length - 1];
            } else {
              targetBody = chatCtx.msgList;
            }
          }
          if (targetBody) {
            var addedCard = tx.appendToolCard(S, chatCtx.msgList, targetBody, subCardKey, 'subagent_response', subArgs, subStatus, {
              agentId: targetId,
              subagent_id: targetId,
              name: subName,
              role: subRole,
              status: subStatus,
              output: subOutput,
              summary: subOutput,
              result: subRes,
              error: ev.error
            });
            if (addedCard) {
              addedCard.dataset.subagentId = targetId;
              if (ev.subagentSessionId) addedCard.dataset.childSession = ev.subagentSessionId;
            }
          }
        }

        // The host publishes canonical child rows. A synthetic copy would race its revision.
        if (!ev.runId && chatCtx.conversation && Array.isArray(chatCtx.conversation.messages)) {
          var msgExists = false;
          for (var mIdx = chatCtx.conversation.messages.length - 1; mIdx >= 0; mIdx--) {
            var msg = chatCtx.conversation.messages[mIdx];
            if (msg?.role === 'tool' && msg.tool_name === 'spawn_subagent') {
              var launchId = msg.result?.agentId || msg.result?.subagent_id || msg.args?.id || msg.args?.agentId || msg.args?.subagent_id;
              if (candidateIds.includes(launchId)) break;
            }
            if (msg && msg.role === 'tool' && msg.tool_name === 'subagent_response') {
              var msgSubId = (msg.result && (msg.result.agentId || msg.result.subagent_id || msg.result.id)) || (msg.args && (msg.args.id || msg.args.agentId)) || '';
              if (msgSubId) {
                for (var mci = 0; mci < candidateIds.length; mci++) {
                  if (msgSubId === candidateIds[mci] && (!subRes.responseCallId || msg.tool_call_id === subRes.responseCallId)) {
                    msgExists = true;
                    msg.content = subOutput || msg.content;
                    if (msg.result) {
                      msg.result.status = subStatus;
                      msg.result.output = subOutput;
                      if (msg.result.summary === subOutput) {
                        delete msg.result.summary;
                      }
                      msg.result.success = ev.type === 'subagent_completed';
                    }
                    break;
                  }
                }
              }
              if (msgExists) break;
            }
          }
          if (!msgExists) {
            var subArgsMsg = (ev.args) || (subRes && subRes.args) || {
              id: targetId,
              name: subName,
              role: subRole,
              task: ev.task || (subRes && subRes.task) || '',
              execution: 'sync'
            };
            if (!subArgsMsg.id) subArgsMsg.id = targetId;
            if (!subArgsMsg.name) subArgsMsg.name = subName;
            if (!subArgsMsg.role) subArgsMsg.role = subRole;
            if (!subArgsMsg.task && (ev.task || (subRes && subRes.task))) subArgsMsg.task = ev.task || (subRes && subRes.task);
            if (!subArgsMsg.execution) subArgsMsg.execution = 'sync';

            chatCtx.conversation.messages.push({
              role: 'tool',
              tool_name: 'subagent_response',
              tool_call_id: subRes.responseCallId || 'call_sub_' + (ev.subagentSessionId || targetId),
              content: subOutput,
              args: subArgsMsg,
              result: {
                agentId: targetId,
                subagent_id: targetId,
                name: subName,
                role: subRole,
                status: subStatus,
                output: subOutput,
                result: subRes,
                error: ev.error
              }
            });
          }
          if (window.saveConversationMessageBatch) {
            window.saveConversationMessageBatch(chatCtx.convId, chatCtx.conversation.messages, chatCtx.conversation.plan);
          }
        }
        break;
      }
      case 'subagent_spawned': {
        var spSub = ev.subagent || {};
        var spId = ev.subagent_id || ev.agentId || spSub.id || spSub.agentId || '';
        if (spId) {
          if (!chatCtx.runningSubagents) chatCtx.runningSubagents = {};
          chatCtx.runningSubagents[spId] = {
            id: spId,
            name: spSub.name || ev.name || spId,
            role: spSub.role || ev.role || 'coder',
            task: spSub.task || ev.task || '',
            status: 'running',
            currentTool: ''
          };
          td.updateRunningSubagentsPanel(chatCtx);
        }
        break;
      }
      case 'subagent_status': {
        var stSubId = ev.subagent_id || ev.agentId || '';
        var stTool = ev.currentTool || '';
        if (stSubId) {
          if (!chatCtx.runningSubagents) chatCtx.runningSubagents = {};
          if (!chatCtx.runningSubagents[stSubId]) {
            chatCtx.runningSubagents[stSubId] = {
              id: stSubId,
              name: ev.name || stSubId,
              role: ev.role || 'coder',
              task: ev.task || '',
              status: 'running',
              currentTool: stTool
            };
          } else {
            chatCtx.runningSubagents[stSubId].currentTool = stTool;
          }
          td.updateRunningSubagentsPanel(chatCtx);
        }
        break;
      }
      case 'agent_status': {
        cb.removeTyping(S.botBody);
        var rawStatus = ev.status || '';
        if (rawStatus === 'preparing_report') {
          if (S.isStreaming && !chatCtx.isUserStopped) {
            cb.removeCallingIndicator(S);
            cx.clearStatusLines(S);
            er.prepare(S.botBody);
          }
          break;
        }
        if (rawStatus === 'generating_image') {
          if (S.isStreaming && !chatCtx.isUserStopped && !S.media) cb.showImageIndicator(S);
          break;
        }
        if (rawStatus === 'waiting' || (typeof rawStatus === 'string' && rawStatus.toLowerCase().indexOf('waiting') !== -1)) {
          break;
        }
        if (rawStatus === 'calling_api' || rawStatus === 'thinking') {
          cb.showCallingIndicator(S, cb.resolveCurrentModel(chatCtx, ev));
          break;
        }
        cb.removeCallingIndicator(S);
        var statusMsg = ev.status === 'executing_tools' ? 'Executing ' + ev.count + ' tool call(s)...' : ev.status || '';
        if (statusMsg) cx.appendStatusLine(S, S.botBody, statusMsg);
        break;
      }
      case 'agent_iteration': {
        er.clearPreparation(S.botBody);
        S.iterationCount = ev.iteration;
        cb.closeThinkBlock(S);
        S.iterationThinkBlock = null;
        S.thinkBlock = null; S.thinkPre = null; S.thinkText = ''; S.iterationThinking = '';
        cx.closeCurrentContentBlock(S);
        cx.clearStatusLines(S);
        cb.showCallingIndicator(S, cb.resolveCurrentModel(chatCtx, ev));
        var runningCards = S.botBody ? S.botBody.querySelectorAll('.cr-tool-card') : [];
        for (var rci = 0; rci < runningCards.length; rci++) {
          var rCard = runningCards[rci];
          if (rCard?._toolEntry || rCard?.classList?.contains('cr-terminal-details')) continue;
          if (rCard && rCard.dataset && !cx.isTerminalCardStatus(rCard.dataset.status)) {
            tx.updateToolCard(chatCtx, rCard, 'interrupted', { message: 'No tool result received.' });
          }
        }
        if (!S.toolContext) S.toolCards = {};
        S._seenToolIds = {};
        S._toolQueue = [];
        S._toolIdCounter = 0;
        break;
      }
      case 'agent_done':
      case 'done': {
        qb.clearQuestionBanner(chatCtx);
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        cb.closeThinkBlock(S);
        cx.closeCurrentContentBlock(S);
        var unclosedCards = S.botBody ? S.botBody.querySelectorAll('.cr-tool-card') : [];
        for (var uci = 0; uci < unclosedCards.length; uci++) {
          var uCard = unclosedCards[uci];
          if (uCard?.classList?.contains('cr-terminal-details')) continue;
          if (uCard && uCard.dataset && !cx.isTerminalCardStatus(uCard.dataset.status)) {
            tx.updateToolCard(chatCtx, uCard, ev.reason === 'stopped' ? 'stopped' : 'interrupted', { message: 'No tool result received.' });
          }
        }
        var finalContent = ev.content || ev.full_content;
        if (finalContent && (!S.botBody || !S.botBody.querySelector('.cr-content-block'))) {
          var finalBlock = cb.appendContentBlock(S.botBody);
          finalBlock.innerHTML = cx.md(finalContent);
          finalBlock.dataset.rawContent = finalContent;
          S.fullResponse = finalContent;
        }
        if (ev.sources && ev.sources.length) {
          S.sources = ev.sources;
          cb.appendSources(S.botBody, ev.sources);
        }
        if (ev.reason === 'max_iterations' && !ev.runId) {
          cb.appendContinueButton(chatCtx, S.botBody);
        }
        if (ev.reason === 'stopped' || (chatCtx && chatCtx.isUserStopped)) {
          var hasAnyContent2 = Boolean(S.fullResponse || finalContent || S.fullThinking || (S._toolCalls && S._toolCalls.length));
          if (!hasAnyContent2) {
            if (S.botBody && !S.botBody.querySelector('.cr-stopped-line')) {
              var stopLine2 = cx.mk('div', 'cr-stopped-line');
              stopLine2.innerHTML = '<span class="cr-stopped-icon">⏹</span><span class="cr-stopped-text">Request stopped by user</span>';
              S.botBody.appendChild(stopLine2);
            }
          } else if (S.botBody && !S.botBody.querySelector('.cr-stopped-tag') && !S.botBody.querySelector('.cr-stopped-line')) {
            var stopTag2 = cx.mk('div', 'cr-stopped-tag');
            stopTag2.innerHTML = '<span class="cr-stopped-icon">⏹</span><span>Stopped by user</span>';
            S.botBody.appendChild(stopTag2);
          }
        }
        S.thinkBlock = null; S.thinkPre = null;
        cx.clearStatusLines(S);
        if (S && S.botBody && (S.fullResponse || finalContent)) {
          cb.appendBotCopyButton(S.botBody, S.fullResponse || finalContent);
        }
        break;
      }
      case 'sources': {
        if (ev.sources && ev.sources.length) {
          S.sources = ev.sources;
          cb.appendSources(S.botBody, ev.sources);
        }
        break;
      }
      case 'agent_error':
      case 'error': {
        cb.removeCallingIndicator(S);
        cb.removeTyping(S.botBody);
        var rawAgentErr = ev.message || ev.error || 'Error from agent';
        syncErrorContextAndUsage(chatCtx, S, rawAgentErr);
        var agentErrMsg = formatErrorMessage(rawAgentErr);
        var existingLine = S.botBody ? S.botBody.querySelector('.cr-error-line') : null;
        var agentErrHtml = '<span class="cr-error-icon">' + cx.I.err + '</span><span class="cr-error-text">' + cx.esc(agentErrMsg) + '</span>';
        if (existingLine) {
          existingLine.innerHTML = agentErrHtml;
        } else {
          var errDiv = cx.mk('div', 'cr-error-line');
          errDiv.innerHTML = agentErrHtml;
          if (S.botBody) S.botBody.appendChild(errDiv);
        }
        if (S.botBody) {
          cb.appendContinueButton(chatCtx, S.botBody);
        }
        cx.clearStatusLines(S);
        break;
      }
      case 'status': {
        cb.removeTyping(S.botBody);
        var rawMsg = ev.message || '';
        if (rawMsg && typeof rawMsg === 'string' && rawMsg.toLowerCase().indexOf('waiting') !== -1) {
          break;
        }
        if (rawMsg) cx.appendStatusLine(S, S.botBody, rawMsg);
        break;
      }
      case 'context_warning': {
        cb.removeTyping(S.botBody);
        var warnText = ev.message || 'Context tokens exceeded safe limit — no error from official provider; continuing.';
        if (S.botBody) {
          var existingWarn = S.botBody.querySelector('.cr-context-warning-line');
          var warnHtml = '<span class="cr-context-warning-icon">⚠</span><span class="cr-context-warning-text">' + cx.esc(warnText) + '</span>';
          if (existingWarn) {
            existingWarn.innerHTML = warnHtml;
          } else {
            var warnDiv = cx.mk('div', 'cr-context-warning-line');
            warnDiv.innerHTML = warnHtml;
            S.botBody.appendChild(warnDiv);
          }
        }
        break;
      }
      case 'context_estimate': {
        ru.updateRequestUsage(chatCtx, ev);
        var reportedContextLimit = Number(ev.context_limit) || 0;
        var reportedRequests = Number(ev.requests) || 0;
        if (!S.currentTurnUsage) {
          S.currentTurnUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_prompt_tokens: 0, estimated_completion_tokens: 0, context_tokens_total: 0, requests: 0 };
        }
        if (reportedRequests > 0) {
          S.currentTurnUsage.requests = Math.max(S.currentTurnUsage.requests || 0, reportedRequests);
        }
        var estBase = S.turnStartUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, context_tokens_total: 0, requests: 0 };
        var prevEstUsage = Object.assign({}, S.sessionUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, requests: 0 });
        var nextEstRequests = Math.max((estBase.requests || 0) + (S.currentTurnUsage.requests || 0), prevEstUsage.requests || 0);
        if (nextEstRequests > 0 || reportedContextLimit > 0) {
          if (reportedContextLimit > 0) {
            prevEstUsage.context_limit = reportedContextLimit;
          }
          if (nextEstRequests > 0) {
            prevEstUsage.requests = nextEstRequests;
          }
          if (ev.failed) {
            prevEstUsage.count_calls = (estBase.count_calls || 0) + (ev.count_calls || 0);
            prevEstUsage.upload_calls = (estBase.upload_calls || 0) + (ev.upload_calls || 0);
          }
          prevEstUsage.currentContext = meter.snapshot(prevEstUsage.currentContext, ev);
          S.sessionUsage = prevEstUsage;
          cx.updateUsageDisplay(chatCtx, prevEstUsage);
          if (chatCtx.conversation) {
            chatCtx.conversation.usage = prevEstUsage;
          }
          if ((!ev.runId || ev.failed) && typeof window.updateConversationUsage === 'function' && chatCtx.convId) {
            window.updateConversationUsage(chatCtx.convId, prevEstUsage);
          }
        }
        break;
      }
      case 'usage': {
        ru.updateRequestUsage(chatCtx, ev);
        if (!S.currentTurnUsage) {
          S.currentTurnUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_prompt_tokens: 0, estimated_completion_tokens: 0, context_tokens_total: 0, requests: 0 };
        }
        if (ev.totalUsage) {
          S.currentTurnUsage.prompt_tokens = ev.totalUsage.prompt_tokens || 0;
          S.currentTurnUsage.completion_tokens = ev.totalUsage.completion_tokens || 0;
          S.currentTurnUsage.total_tokens = ev.totalUsage.total_tokens || 0;
          S.currentTurnUsage.estimated_prompt_tokens = ev.totalUsage.estimated_prompt_tokens || 0;
          S.currentTurnUsage.estimated_completion_tokens = ev.totalUsage.estimated_completion_tokens || 0;
          S.currentTurnUsage.cached_input_tokens = ev.totalUsage.cached_input_tokens || 0;
          S.currentTurnUsage.unreported_calls = ev.totalUsage.unreportedCalls || 0;
          if (typeof ev.totalUsage.requests === 'number' && ev.totalUsage.requests > 0) {
            S.currentTurnUsage.requests = Math.max(S.currentTurnUsage.requests || 0, ev.totalUsage.requests);
          }
          if (typeof ev.totalUsage.context_tokens_total === 'number' && ev.totalUsage.context_tokens_total > 0) {
            S.currentTurnUsage.context_tokens_total = Math.max(S.currentTurnUsage.context_tokens_total || 0, ev.totalUsage.context_tokens_total);
          }
        } else if (ev.usage) {
          S.currentTurnUsage.prompt_tokens += (ev.usage.prompt_tokens || 0);
          S.currentTurnUsage.completion_tokens += (ev.usage.completion_tokens || 0);
          S.currentTurnUsage.total_tokens += (ev.usage.total_tokens || 0);
          S.currentTurnUsage.context_tokens_total += (ev.usage.prompt_tokens || 0) + (ev.usage.completion_tokens || 0);
        }

        var base = S.turnStartUsage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, context_tokens_total: 0, requests: 0 };

        var prevUsage = (chatCtx.conversation && chatCtx.conversation.usage) || S.sessionUsage || {};
        var prevPrompt = prevUsage.prompt_tokens || 0;
        var prevCompletion = prevUsage.completion_tokens || 0;
        var prevTotal = prevUsage.total_tokens || (prevPrompt + prevCompletion);
        var prevRequests = prevUsage.requests || 0;
        var prevEstimatedPrompt = prevUsage.estimated_prompt_tokens || 0;
        var prevEstimatedCompletion = prevUsage.estimated_completion_tokens || 0;

        var calcPrompt = (base.prompt_tokens || 0) + (S.currentTurnUsage.prompt_tokens || 0);
        var calcCompletion = (base.completion_tokens || 0) + (S.currentTurnUsage.completion_tokens || 0);
        var calcTotal = (base.total_tokens || 0) + (S.currentTurnUsage.total_tokens || 0);
        var estimatedPrompt = (base.estimated_prompt_tokens || 0) + (S.currentTurnUsage.estimated_prompt_tokens || 0);
        var estimatedCompletion = (base.estimated_completion_tokens || 0) + (S.currentTurnUsage.estimated_completion_tokens || 0);
        var calcRequests = (base.requests || 0) + (S.currentTurnUsage.requests || 0);

        var cumulative = {
          cacheReports: S.sessionUsage?.cacheReports || [],
          childReports: S.sessionUsage?.childReports,
          currentContext: meter.snapshot(S.sessionUsage?.currentContext, ev),
          count_calls: (base.count_calls || 0) + (ev.totalUsage?.count_calls || 0),
          upload_calls: (base.upload_calls || 0) + (ev.totalUsage?.upload_calls || 0),
          failed_calls: (base.failed_calls || 0) + (ev.totalUsage?.failed_calls || 0),
          interrupted_calls: (base.interrupted_calls || 0) + (ev.totalUsage?.interrupted_calls || 0),
          retries: (base.retries || 0) + (ev.totalUsage?.retries || 0),
          reasoning_tokens: (base.reasoning_tokens || 0) + (ev.totalUsage?.reasoning_tokens || 0),
          prompt_tokens: Math.max(calcPrompt, prevPrompt),
          completion_tokens: Math.max(calcCompletion, prevCompletion),
          total_tokens: Math.max(calcTotal, prevTotal),
          estimated_prompt_tokens: Math.max(estimatedPrompt, prevEstimatedPrompt),
          estimated_completion_tokens: Math.max(estimatedCompletion, prevEstimatedCompletion),
          cached_input_tokens: (base.cached_input_tokens || 0) + (S.currentTurnUsage.cached_input_tokens || 0),
          unreported_calls: (base.unreported_calls || 0) + (S.currentTurnUsage.unreported_calls || 0),
          context_tokens_total: Math.max(
            (base.context_tokens_total || 0) + (S.currentTurnUsage.context_tokens_total || 0),
            prevUsage.context_tokens_total || ((prevUsage.prompt_tokens || 0) + (prevUsage.completion_tokens || 0))
          ),
          context_tokens_estimated: false,
          context_limit: (ev.totalUsage && ev.totalUsage.context_limit) || (ev.usage && ev.usage.context_limit) || prevUsage.context_limit || cx.getModelContextLimit(chatCtx.model) || 0,
          requests: Math.max(calcRequests, prevRequests)
        };
        S.sessionUsage = cumulative;
        if (ev.requestComplete && ev.status && ev.status !== 'completed') window.updateConversationUsage?.(chatCtx.convId, cumulative);
        cx.updateUsageDisplay(chatCtx, cumulative);
        if (chatCtx.conversation) {
          chatCtx.conversation.usage = cumulative;
        }
        if (!ev.runId && typeof window.updateConversationUsage === 'function' && chatCtx.convId && S.sessionUsage) {
          window.updateConversationUsage(chatCtx.convId, S.sessionUsage);
        }
        break;
      }
      case 'keepalive': {
        break;
      }
      case 'checkpoints_created': {
        if (ev.checkpoints && ev.checkpoints.length) {
          for (var cpi = 0; cpi < ev.checkpoints.length; cpi++) {
            var cp = ev.checkpoints[cpi];
            var exists = false;
            for (var ce = 0; ce < S._currentCheckpoints.length; ce++) {
              if (S._currentCheckpoints[ce].id === cp.id) { exists = true; break; }
            }
            if (!exists) {
              S._currentCheckpoints.push(cp);
            }

            var targetCard = null;
            var prior = groups.settled(S, cp.toolCallId);
            if (prior) {
              prior.undo = { id: cp.id, path: cp.filePath, label: cp.label || cp.filePath, session: chatCtx.convId };
              if (prior.card) ck.appendCheckpointUndoForCard(prior.card, cp.id, cp.filePath, cp.label || cp.filePath, chatCtx.convId);
              continue;
            }
            if (cp.toolCallId && S.toolCards[cp.toolCallId]) {
              targetCard = S.toolCards[cp.toolCallId];
            }
            var normCpPath = String(cp.filePath || '').replace(/\\/g, '/').toLowerCase();
            var searchRoot2 = S.botBody || (chatCtx && chatCtx.msgList);

            if (!targetCard && searchRoot2 && normCpPath) {
              var domDiffCards2 = searchRoot2.querySelectorAll('.cr-diff-card');
              for (var ddci2 = domDiffCards2.length - 1; ddci2 >= 0; ddci2--) {
                var dCard2 = domDiffCards2[ddci2];
                var cardFilePath2 = String(dCard2.dataset.filePath || '').replace(/\\/g, '/').toLowerCase();
                var hasUndo2 = dCard2.nextElementSibling && dCard2.nextElementSibling.classList && dCard2.nextElementSibling.classList.contains('cr-tool-undo-bar');
                if (!hasUndo2 && cardFilePath2 && (cardFilePath2 === normCpPath || normCpPath.endsWith(cardFilePath2) || cardFilePath2.endsWith(normCpPath))) {
                  targetCard = dCard2;
                  break;
                }
              }
            }

            if (!targetCard && searchRoot2 && normCpPath) {
              var domCards2 = searchRoot2.querySelectorAll('.cr-tool-card');
              for (var dci2 = domCards2.length - 1; dci2 >= 0; dci2--) {
                var cEl = domCards2[dci2];
                var cTool = cEl.dataset.toolName || '';
                var isFileTool = (cTool === 'create_folder' || cTool === 'delete_folder' || cTool === 'write_file' || cTool === 'edit_file' || cTool === 'patch_file' || cTool === 'delete_file');
                if (isFileTool) {
                  var cFile = String(cEl.dataset.filePath || '').replace(/\\/g, '/').toLowerCase();
                  var hasUndo1 = cEl.nextElementSibling && cEl.nextElementSibling.classList && cEl.nextElementSibling.classList.contains('cr-tool-undo-bar');
                  if (!hasUndo1) {
                    if (cFile && (cFile === normCpPath || normCpPath.endsWith(cFile) || cFile.endsWith(normCpPath))) {
                      targetCard = cEl;
                      break;
                    } else if (!cFile && dci2 === domCards2.length - 1) {
                      targetCard = cEl;
                      break;
                    }
                  }
                }
              }
            }
            if (targetCard) {
              ck.appendCheckpointUndoForCard(targetCard, cp.id, cp.filePath, cp.label, cp.parentSessionId || cp.sessionId);
            }
            if (cp.filePath && cp.id) {
              ck.setSubagentDiffCheckpoint(cp.parentSessionId || cp.sessionId || chatCtx.convId, cp.filePath, cp.id);
            }
          }
        }
        break;
      }
      case 'request_diff': {
        var isSubagentDiff = !!(ev.agentType === 'subagent' || ev.subagentName || ev.subagentId || (ev.parentSessionId && ev.parentSessionId === chatCtx.convId));
        if (isSubagentDiff) {
          ck.saveSubagentDiff(chatCtx.convId, ev);
          var subArea = document.getElementById('subagents-area-container');
          if (subArea && subArea.style.display !== 'none' && typeof window.renderSubagentsView === 'function') {
            window.renderSubagentsView(subArea);
          }
          cb.removeTyping(S.botBody);
          df.appendSubagentDiffPermissionCard(chatCtx, S.botBody, ev);
          cx.closeCurrentContentBlock(S);
        } else {
          cb.removeTyping(S.botBody);
          df.appendDiffCard(chatCtx, S.botBody, ev);
          cx.closeCurrentContentBlock(S);
        }
        break;
      }
      case 'terminal_start': {
        cb.removeTyping(S.botBody);
        var termId = ev.terminalId || 'term_' + Date.now();
        S._activeTerminalId = termId;

        var termCard = S._terminalCards[termId] || S.toolCards[ev.toolCallId] || S.startingTerminal;
        S.startingTerminal = null;

        if (termCard) {
          termCard.dataset.terminalId = termId;
          var isEvBg = !!ev.background;
          termCard.dataset.isBackground = isEvBg ? 'true' : 'false';
          var termBadgeText = isEvBg ? 'CodeRun(BG)' : 'CodeRun(main)';
          var termBadgeMod = isEvBg ? 'cr-term-badge-tag--bg' : 'cr-term-badge-tag--main';
          var titleGroup = termCard.querySelector('.cr-tool-card-title-group');
          var commandText = ev.command || ev.cmd || ev.commandLine || '';
          if (titleGroup) {
            var titleRow = titleGroup.querySelector('.cr-tool-card-title-row');
            if (!titleRow) {
              var titleSpan = titleGroup.querySelector('.cr-tool-card-title');
              titleRow = cx.mk('span', 'cr-tool-card-title-row');
              if (titleSpan) {
                titleGroup.insertBefore(titleRow, titleSpan);
                titleRow.appendChild(titleSpan);
              } else {
                titleGroup.insertBefore(titleRow, titleGroup.firstChild);
              }
            }
            var existingBadge = titleGroup.querySelector('.cr-term-badge-tag');
            if (!existingBadge) {
              var badgeEl = cx.mk('span', 'cr-tool-badge cr-term-badge-tag ' + termBadgeMod);
              badgeEl.textContent = termBadgeText;
              badgeEl.title = 'Terminal: ' + termBadgeText;
              titleRow.appendChild(badgeEl);
            } else {
              existingBadge.className = 'cr-tool-badge cr-term-badge-tag ' + termBadgeMod;
              existingBadge.removeAttribute('style');
              existingBadge.textContent = termBadgeText;
              existingBadge.title = 'Terminal: ' + termBadgeText;
              if (existingBadge.parentNode !== titleRow) {
                titleRow.appendChild(existingBadge);
              }
            }
            if (commandText && !titleGroup.querySelector('.cr-tool-card-subtitle')) {
              var subSpan = cx.mk('span', 'cr-tool-card-subtitle');
              subSpan.textContent = commandText;
              subSpan.title = commandText;
              titleGroup.appendChild(subSpan);
            }
          }
          var headerTitle = termCard.querySelector('.cr-terminal-header-title');
          if (headerTitle) {
            if (commandText && !headerTitle.textContent.includes(commandText)) {
              headerTitle.textContent = '[' + termBadgeText + '] ' + commandText;
            } else if (!headerTitle.textContent.includes('CodeRun(')) {
              headerTitle.textContent = '[' + termBadgeText + '] ' + headerTitle.textContent;
            }
          }
          tr.setTerminalCardStatus(termCard, 'running');
          if (!termCard.open) groups.terminalDelivery(termCard._toolEntry, false);
          S._terminalCards[termId] = termCard;
        } else {
          var emergencyKey = 'run_terminal_term_' + (++S._toolIdCounter) + '_' + Date.now();
          var emergencyCmd = ev.command || ev.cmd || ev.commandLine || '';
          termCard = tr.appendTerminalCard(S, chatCtx.msgList, S.botBody, emergencyKey, 'run_terminal',
            { command: emergencyCmd, shell: ev.shell || '', platform: ev.platform || '', background: ev.background },
            'running', null);
          termCard.dataset.terminalId = termId;
          if (ev.background) {
            termCard.dataset.isBackground = 'true';
          }
          S.toolCards[emergencyKey] = termCard;
          S._toolQueue.push({ key: emergencyKey, toolName: 'run_terminal', id: emergencyKey });
          S._terminalCards[termId] = termCard;
        }
        if (termId && S._terminalCardOrder.indexOf(termId) === -1) {
          S._terminalCardOrder.push(termId);
        }
        for (var tci = 0; tci < S._terminalCardOrder.length - 1; tci++) {
          var oldCard = S._terminalCards[S._terminalCardOrder[tci]];
          if (oldCard && !oldCard._toolEntry && !oldCard.dataset.userOpened) oldCard.open = false;
        }
        cx.closeCurrentContentBlock(S);
        break;
      }
      case 'terminal_output': {
        var termId = ev.terminalId;
        var cleanChunk = cx.stripAnsi(ev.chunk || '');
        if (!cleanChunk) break;
        if (termId && S._terminalCards[termId]) {
          tr.appendTerminalCardOutput(chatCtx.msgList, S._terminalCards[termId], cleanChunk);
        }
        break;
      }
      case 'terminal_exit': {
        var termId = ev.terminalId || ev.taskId || '';
        var exitCode = ev.exitCode;
        var duration = ev.duration;
        var execStatus = tr.determineExecStatus(exitCode, duration, ev);
        var exitTermCard = (termId && S._terminalCards[termId]) || null;
        if (!exitTermCard && S.botBody && termId) {
          var domTermCards = S.botBody.querySelectorAll('.cr-terminal-details');
          for (var dti = domTermCards.length - 1; dti >= 0; dti--) {
            if (domTermCards[dti].dataset && (domTermCards[dti].dataset.terminalId === termId || domTermCards[dti].dataset.taskId === termId)) {
              exitTermCard = domTermCards[dti];
              break;
            }
          }
        }
        if (exitTermCard) {
          tr.setTerminalCardStatus(exitTermCard, execStatus, exitCode, duration, ev);
          if (execStatus !== 'waiting' && exitTermCard.dataset.userOpened !== 'true') {
            exitTermCard.open = false;
          }
        }
        if (chatCtx.conversation && Array.isArray(chatCtx.conversation.messages)) {
          var settledTermState = (ev.stopped || ev.cancelled || exitCode === 130)
            ? 'stopped'
            : (exitCode == null ? 'unknown' : (exitCode === 0 ? 'completed' : 'failed'));
          for (var tmi = chatCtx.conversation.messages.length - 1; tmi >= 0; tmi--) {
            var tMsg = chatCtx.conversation.messages[tmi];
            if (!tMsg || tMsg.role !== 'tool' || tMsg.tool_name !== 'run_terminal' || !tMsg.result) continue;
            var msgTId = tMsg.result.task_id || tMsg.result.taskId || '';
            if (termId && termId === msgTId && ['pending', 'running', 'waiting', 'waiting_for_input', 'submitted_to_terminal'].includes(tMsg.result.status)) {
              tMsg.result.status = settledTermState;
              tMsg.result.outcomeStatus = settledTermState === 'completed' ? 'succeeded' : settledTermState;
              tMsg.result.success = settledTermState === 'completed';
              if (exitCode != null) {
                tMsg.result.exit_code = exitCode;
                tMsg.result.exitCode = exitCode;
              }
              break;
            }
          }
          // Host terminal history is reconciled by the session exit callback.
          if (!ev.runId && window.saveConversationMessageBatch) {
            window.saveConversationMessageBatch(chatCtx.convId, chatCtx.conversation.messages, chatCtx.conversation.plan);
          }
        }
        if (S._activeTerminalId === termId) {
          S._activeTerminalId = null;
        }
        break;
      }
      case 'terminal_error': {
        var termId = ev.terminalId;
        var errMsg = ev.message || 'Unknown error';
        var execStatus = 'error';
        if (termId && S._terminalCards[termId]) {
          tr.setTerminalCardStatus(S._terminalCards[termId], execStatus, -1, null, { message: errMsg });
        } else {
          var pendingTermCard = tx.getLastPendingCard(S);
          if (pendingTermCard && pendingTermCard.dataset.toolName === 'run_terminal') {
            tr.setTerminalCardStatus(pendingTermCard, execStatus, -1, null, { message: errMsg });
          }
        }
        break;
      }
      case 'terminal_line': {
        if (window.appendTerminalLine) {
          window.appendTerminalLine(ev.message, ev.outputType);
        }
        break;
      }
      case 'compactCheckpoint': {
        if (ev && ev.checkpoint) {
          ck.applyCompactCheckpointMessage(ev, chatCtx);
        }
        break;
      }
    }
  }
}

function finishStream(chatCtx, S, isStopped) {
  cx.closeCurrentContentBlock(S);
  cb.removeCallingIndicator(S);
  cb.removeTyping(S.botBody);
  cx.clearStatusLines(S);
  qb.clearQuestionBanner(chatCtx);
  pm.clearAllPendingControls(chatCtx, isStopped ? '✗ Cancelled' : '✗ Closed');
  S.thinkBlock = null; S.thinkPre = null;
  if (chatCtx && chatCtx.conversation && chatCtx.conversation.plan) {
    td.renderTodos(chatCtx, chatCtx.conversation.plan);
  } else if (chatCtx && chatCtx.todosPanel) {
    chatCtx.todosPanel.style.display = 'none';
    chatCtx.todosPanel.innerHTML = '';
  }
  if (S.sessionUsage) {
    S.turnStartUsage = {
      ...S.sessionUsage,
      prompt_tokens: S.sessionUsage.prompt_tokens || 0,
      completion_tokens: S.sessionUsage.completion_tokens || 0,
      total_tokens: S.sessionUsage.total_tokens || 0,
      estimated_prompt_tokens: S.sessionUsage.estimated_prompt_tokens || 0,
      estimated_completion_tokens: S.sessionUsage.estimated_completion_tokens || 0,
      cached_input_tokens: S.sessionUsage.cached_input_tokens || 0,
      unreported_calls: S.sessionUsage.unreported_calls || 0,
      context_tokens_total: typeof S.sessionUsage.context_tokens_total === 'number'
        ? S.sessionUsage.context_tokens_total
        : (S.sessionUsage.prompt_tokens || 0) + (S.sessionUsage.completion_tokens || 0),
      context_limit: S.sessionUsage.context_limit || 0,
      requests: S.sessionUsage.requests || 0
    };
    S.currentTurnUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_prompt_tokens: 0, estimated_completion_tokens: 0, cached_input_tokens: 0, unreported_calls: 0, context_tokens_total: 0, requests: 0 };
  }
  if (S && S.botBody) {
    var wasAborted = Boolean(isStopped || (chatCtx && chatCtx.isUserStopped));
    var hasAnyContent = Boolean(S.fullResponse || S.fullThinking || (S._toolCalls && S._toolCalls.length));
    if (wasAborted) {
      if (!hasAnyContent) {
        if (!S.botBody.querySelector('.cr-stopped-line')) {
          var stopLine = cx.mk('div', 'cr-stopped-line');
          stopLine.innerHTML = '<span class="cr-stopped-icon">⏹</span><span class="cr-stopped-text">Request stopped by user</span>';
          S.botBody.appendChild(stopLine);
        }
      } else if (!S.botBody.querySelector('.cr-stopped-tag') && !S.botBody.querySelector('.cr-stopped-line')) {
        var stopTag = cx.mk('div', 'cr-stopped-tag');
        stopTag.innerHTML = '<span class="cr-stopped-icon">⏹</span><span>Stopped by user</span>';
        S.botBody.appendChild(stopTag);
      }
    } else if (!hasAnyContent && !S.botBody.querySelector('.cr-error-line') && !S.botBody.querySelector('.cr-stopped-line')) {
      var emptyLine = cx.mk('div', 'cr-error-line');
      emptyLine.innerHTML = '<span class="cr-error-icon">' + cx.I.err + '</span><span class="cr-error-text">No response received. The model connection ended without returning output.</span>';
      S.botBody.appendChild(emptyLine);
    }
    if (S.fullResponse) {
      cb.appendBotCopyButton(S.botBody, S.fullResponse);
    }
  }
  if (chatCtx) {
    chatCtx.isUserStopped = false;
  }
}
