import * as hp from '../hooks/hookProgress.js';
import * as wp from '../permissions/workPicker.js';
import * as compact from './compactionStatus.js';
// chatViewManager.js
// Builds the chat workspace DOM, mounts conversation contexts, and registers chat hooks.
// Pure functions, traditional function declarations only.

import * as cpick from '../permissions/composerPermissions.js';
import * as mn from '../models/chatModelNotice.js';
import * as ds from '../dashboard/dashboardState.js';
import * as sc from './showCommitState.js';
import * as cb from './chatBubbles.js';
import * as cx from './chatContextState.js';
import * as hl from './chatHistoryLoader.js';
import * as sw from './slidingWindowController.js';
import * as composer from './composerActions.js';
import * as se from './chatStreamEngine.js';
import * as df from '../diffs/diffCardRenderer.js';
import * as pm from '../permissions/permissionCardRenderer.js';
import * as td from '../planning/todosPanelRenderer.js';

// ==========================================
// CHAT VIEW SHELL MOUNT & LIFECYCLE
// ==========================================

function buildShell() {
  return (
    '<div class="cr-root">' +
      '<div class="cr-msg-list-wrap">' +
        '<div class="cr-msg-list"></div>' +
        '<button type="button" class="cr-scroll-bottom-btn" title="Scroll to bottom" aria-label="Scroll to bottom" style="display:none">' +
          '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="cr-composer">' +
        '<div class="cr-todos-panel" style="display:none"></div>' +
        '<div class="cr-running-subagents-panel" style="display:none"></div>' +
        '<div class="cr-agent-controls-panel" style="display:none"></div>' +
        '<div class="cr-question-banner" style="display:none"></div>' +
        '<div class="cr-tts-banner" style="display:none" aria-hidden="true">' +
          '<div class="cr-tts-banner-info">' +
            '<span class="cr-tts-banner-icon">' + cx.I.volumeOn + '</span>' +
            '<span class="cr-tts-banner-text">AGENT SPEAKING</span>' +
          '</div>' +
          '<div class="cr-tts-banner-actions">' +
            '<button type="button" class="cr-tts-action-btn cr-tts-action-btn--mute" title="Mute voice output">Mute</button>' +
            '<button type="button" class="cr-tts-action-btn cr-tts-action-btn--stop" title="Stop speaking now">Stop</button>' +
          '</div>' +
        '</div>' +
        '<div class="cr-img-preview" style="display:none">' +
          '<img class="cr-preview-img" src="" alt=""/>' +
          '<button type="button" class="cr-clear-img-btn" title="Remove">' + cx.I.close + '</button>' +
        '</div>' +
        '<div class="cr-compacting" role="status" aria-live="polite" hidden>Compacting conversation</div>' +
        '<div class="cr-model-notice" hidden>' +
          '<span class="cr-model-notice-text" role="status" aria-live="polite"></span>' +
          '<button type="button" class="cr-model-notice-action">Choose a language model</button>' +
        '</div>' +
        wp.card() +
        '<div class="cr-composer-row">' +
          '<div class="cr-attachment-list"></div>' +
          '<dialog class="cr-attachment-options" aria-label="Attachment options"><div class="cr-file-detail"></div><label><input type="checkbox" class="cr-upload-files"> Use Files API for this run</label> <label><input type="checkbox" class="cr-share-files"> Share originals with same-model subagents</label></dialog>' +
          '<div class="cr-attachment-notice" role="status"></div>' +
          '<div class="cr-input-wrap">' +
            '<textarea class="cr-textarea" rows="1" aria-label="Message CodeRun" title="Shift+Enter for a new line" placeholder="Ask anything..."></textarea>' +
          '</div>' +
          '<div class="cr-composer-actions">' +
            '<button type="button" class="cr-attach-btn" title="Attach images, documents, audio, video or text files">' + cx.I.attach + '</button>' +
            wp.picker() + cpick.permissionPicker() +
            '<span class="cr-action-space"></span>' +
            '<span class="cr-voice-controls">' +
              '<select class="cr-mic-language" aria-label="Dictation language" title="Dictation language" hidden>' +
                '<option value="en">English</option><option value="te">Telugu</option>' +
                '<option value="hi">Hindi</option>' +
              '</select>' +
            '<button type="button" class="cr-mic-btn" title="On-device voice dictation" style="display:none" aria-hidden="true">' + cx.I.mic + '</button></span>' +
            '<button type="button" class="cr-send-btn" title="Send">' + cx.I.send + '</button>' +
            '<button type="button" class="cr-stop-btn" title="Stop generation" style="display:none">' + cx.I.stop + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="cr-composer-footer">' +
          '<span class="cr-dictation-status" role="status" aria-live="polite" aria-hidden="true"></span>' +
          '<div class="cr-usage-wrapper">' +
            '<button type="button" class="cr-usage-badge" title="Session usage and latest request">' +
              '<span class="cr-usage-icon">' + cx.I.database + '</span>' +
              '<span class="cr-base-usage" hidden>Base …</span>' +
              '<span class="cr-context-now" hidden></span>' +
              '<span class="cr-cache-hit" aria-live="polite" aria-atomic="true">Cache-hit: NONE</span>' +
            '</button>' +
            '<div class="cr-usage-card">' +
              '<div class="cr-usage-card-header">' +
                '<div class="cr-usage-header-left">' +
                  '<span class="cr-usage-header-icon">' + cx.I.barChart + '</span>' +
                  '<span class="cr-usage-card-title">Session Info</span>' +
                '</div>' +
                '<button type="button" class="cr-usage-close-btn" title="Close">' + cx.I.close + '</button>' +
              '</div>' +
              '<div class="cr-usage-card-section cr-usage-total-section">' +
                '<span class="cr-usage-label" title="Total provider-reported and estimated input/output token consumption by the main agent across this conversation. Repeated history counts again.">Session total</span>' +
                '<span class="cr-usage-val-total">0 tokens</span>' +
              '</div>' +
              '<div class="cr-live-context">' +
                '<strong class="cr-context-description"></strong><progress aria-label="Context Window" max="100" hidden></progress>' +
                '<div class="cr-context-detail"></div><div class="cr-agent-costs"></div>' +
              '</div>' +
              '<div class="cr-base-detail" hidden></div>' +
              '<div class="cr-request-info">No API request yet</div>' +
              '<div class="cr-usage-metrics-list">' +
                '<div class="cr-usage-metric-row">' +
                  '<div class="cr-usage-metric-left">' +
                    '<span class="cr-usage-metric-icon cr-usage-icon--up">' + cx.I.arrowUp + '</span>' +
                    '<span class="cr-usage-metric-name" title="Cumulative input tokens across all provider requests. Previous context is sent again on later requests, so this total can exceed the context window.">Input Consumed</span>' +
                  '</div>' +
                  '<span class="cr-usage-val-input">0</span>' +
                '</div>' +
                '<div class="cr-usage-metric-row">' +
                  '<div class="cr-usage-metric-left">' +
                    '<span class="cr-usage-metric-icon cr-usage-icon--down">' + cx.I.arrowDown + '</span>' +
                    '<span class="cr-usage-metric-name">Output Consumed</span>' +
                  '</div>' +
                  '<span class="cr-usage-val-output">0</span>' +
                '</div>' +
                '<div class="cr-usage-metric-row">' +
                  '<div class="cr-usage-metric-left">' +
                    '<span class="cr-usage-metric-icon cr-usage-icon--gear">' + cx.I.gear + '</span>' +
                    '<span class="cr-usage-metric-name">API Requests</span>' +
                  '</div>' +
                  '<span class="cr-usage-val-requests">0</span>' +
                '</div>' +
                '<div class="cr-usage-metric-row">' +
                  '<div class="cr-usage-metric-left">' +
                    '<span class="cr-usage-metric-icon cr-usage-icon--clock">' + cx.I.clock + '</span>' +
                    '<span class="cr-usage-metric-name">Session Duration</span>' +
                  '</div>' +
                  '<span class="cr-usage-val-duration">0s</span>' +
                '</div>' +
              '</div>' +
              '<small class="cr-compact-result" role="status"></small>' +
              '<button type="button" class="cr-compact-btn" id="cr-compact-btn"><span class="cr-compact-label">Compact chat</span></button>' +
            '</div>' +
          '</div>' +
          '<small class="cr-commit-state" role="status" aria-live="polite"></small>' +
          '<span class="cr-char-count">0</span>' +
          '<span class="cr-hint">Shift+Enter · new line</span>' +
        '</div>' +
      '</div>' +
      '<input type="file" class="cr-file-input" multiple accept="image/png,image/jpeg,image/webp,application/pdf,.zip,.ppt,.pptx,.xls,.xlsx,.doc,.docx,.odt,.ods,.odp,.wav,.mp3,.ogg,.m4a,.aac,.flac,.mp4,.webm,.mpeg,.mov,.avi,text/*,.js,.ts,.jsx,.tsx,.py,.json,.md,.yaml,.yml,.rs,.go,.java,.cs,.sql,.log,.toml,.c,.cpp,.h,.ps1,.sh" style="display:none"/>' +
    '</div>'
  );
}

export function renderChatSpace(container, conversation, options) {
  try {
    if (!container || !conversation) return;
    options = options || {};
    if (cx.renderState._renderTimer) { clearTimeout(cx.renderState._renderTimer); cx.renderState._renderTimer = null; }
    if (cx.scrollState._scrollRAF) { cancelAnimationFrame(cx.scrollState._scrollRAF); cx.scrollState._scrollRAF = null; cx.scrollState._scrollTargetEl = null; }
    cx.clearTodosAutoHideTimer();
    if (!window._chatCtxRegistry) window._chatCtxRegistry = {};

    var convId = conversation.id;
    var prevStreamCtx = window._chatCtxRegistry[convId] || null;
    var baseUrl = options.baseUrl || (window.getDashboardBaseUrl ? window.getDashboardBaseUrl() : 'http://localhost:11434/v1');
    var model = options.model || (window.getDashboardModel ? window.getDashboardModel() : '');
    var workspace = options.workspaceFolder || (window.getDashboardWorkspace ? window.getDashboardWorkspace() : '');
    var onStreamStart = options.onStreamStart || cx.noop;
    var onStreamEnd = options.onStreamEnd || cx.noop;
    var onStreamError = options.onStreamError || cx.noop;

    var previousChat = window._activeChatCtx;
    if (previousChat) {
      clearTimeout(previousChat.planTimer);
      previousChat.startRevision = null;
    }
    container.innerHTML = buildShell();

    var msgList    = container.querySelector('.cr-msg-list');
    var scrollBottomBtn = container.querySelector('.cr-scroll-bottom-btn');
    var input      = container.querySelector('.cr-textarea');
    var micBtn     = container.querySelector('.cr-mic-btn');
    var ttsBanner  = container.querySelector('.cr-tts-banner');
    var ttsTextEl  = container.querySelector('.cr-tts-banner-text');
    var ttsMuteBtn = container.querySelector('.cr-tts-action-btn--mute');
    var ttsStopBtn = container.querySelector('.cr-tts-action-btn--stop');
    var sendBtn    = container.querySelector('.cr-send-btn');
    var attachBtn  = container.querySelector('.cr-attach-btn');
    var fileInput  = container.querySelector('.cr-file-input');
    var previewBox = container.querySelector('.cr-img-preview');
    var previewImg = container.querySelector('.cr-preview-img');
    var clearImg   = container.querySelector('.cr-clear-img-btn');
    var charCount  = container.querySelector('.cr-char-count');
    var stopBtn    = container.querySelector('.cr-stop-btn');
    var todosPanel = container.querySelector('.cr-todos-panel');
    var runningSubagentsPanel = container.querySelector('.cr-running-subagents-panel');
    var controlsPanel = container.querySelector('.cr-agent-controls-panel');
    var questionBanner = container.querySelector('.cr-question-banner');

    var S = {
      isStreaming: false,
      botBody: null,
      thinkBlock: null,
      thinkPre: null,
      thinkText: '',
      fullThinking: '',
      iterationThinking: '',
      thinkingKey: 'reasoning_content',
      contentDiv: null,
      contentText: '',
      actionList: null,
      actionMap: {},
      fullResponse: '',
      sources: [],
      toolCallBlocks: {},
      iterationCount: 0,
      statusLines: [],
      _terminalCards: {},
      _activeTerminalId: null,
      _terminalCardOrder: [],
      _currentCheckpoints: [],
      toolCards: {},
      _toolQueue: [],
      _toolCalls: [],
      _toolIdCounter: 0,
      _seenToolIds: {},
      sessionUsage: null,
      turnStartUsage: null,
      currentTurnUsage: null,
      latestContextTokens: 0,
      latestContextApproximate: false,
      timeline: null
    };

    var chatCtx = {
      container: container,
      conversation: conversation,
      options: options,
      convId: convId,
      baseUrl: baseUrl,
      model: model,
      workspace: workspace,
      onStreamStart: onStreamStart,
      onStreamEnd: onStreamEnd,
      onStreamError: onStreamError,
      msgList: msgList,
      input: input,
      modelNotice: container.querySelector('.cr-model-notice'),
      sendBtn: sendBtn,
      attachBtn: attachBtn,
      fileInput: fileInput,
      previewBox: previewBox,
      previewImg: previewImg,
      clearImg: clearImg,
      charCount: charCount,
      stopBtn: stopBtn,
      todosPanel: todosPanel,
      runningSubagentsPanel: runningSubagentsPanel,
      controlsPanel: controlsPanel,
      questionBanner: questionBanner,
      pendingImage: null,
      abortCtrl: null,
      S: S,
      runningSubagents: {},
      permissionQueue: []
    };

    if (conversation.usage) {
      S.sessionUsage = conversation.usage;
    } else {
      S.sessionUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, context_tokens_total: 0, requests: 0 };
    }
    S.turnStartUsage = {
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
    S.latestContextTokens = S.turnStartUsage.context_tokens_total;
    S.latestContextApproximate = false;
    cx.updateUsageDisplay(chatCtx, S.sessionUsage);

    function onStopStream() { se.stopCurrentChatStream(chatCtx); }
    window.stopCurrentChatStream = onStopStream;

    function onRefreshActiveAgentControls() {
      pm.updateAgentControlsPanel(chatCtx);
    }
    window.refreshActiveAgentControls = onRefreshActiveAgentControls;

    if (msgList) {
      msgList._scrollBottomBtn = scrollBottomBtn;
      msgList._autoScrollPaused = false;
      msgList._programmaticScroll = false;
      msgList._scrollForce = false;
      msgList._lastScrollTop = msgList.scrollTop || 0;
      function onMsgListScroll() {
        cx.handleMsgListScroll(msgList);
        sw.handleSlidingWindowScroll(chatCtx);
      }
      msgList.addEventListener('scroll', onMsgListScroll, { passive: true });
    }
    if (scrollBottomBtn && msgList) {
      function onScrollBottomBtnClick() {
        if (chatCtx.conversation && chatCtx.conversation.hasMoreNewer) {
          sw.requestNewerWindowSlice(chatCtx, true);
          return;
        }
        cx.scrollBottom(msgList, true);
      }
      scrollBottomBtn.addEventListener('click', onScrollBottomBtnClick);
    }

    if (conversation.plan) {
      td.renderTodos(chatCtx, conversation.plan);
    } else {
      if (todosPanel) todosPanel.style.display = 'none';
    }
    if (prevStreamCtx?.S?.isStreaming) chatCtx.pendingDiffs = new Map(prevStreamCtx.pendingDiffs);
    if (prevStreamCtx?.S?.isStreaming && prevStreamCtx.permissionQueue?.length) {
      chatCtx.permissionQueue = prevStreamCtx.permissionQueue.slice();
    }
    hl.loadHistory(chatCtx, msgList, conversation.messages || []);

    prevStreamCtx?.detachActions?.();
    composer.mount(chatCtx, onDoSendAction);
    function onInputTextChange() { se.handleInputTextChange(input, charCount, sendBtn); }
    input.addEventListener('input', onInputTextChange);
    function onDoSendAction() { se.doSend(chatCtx); }
    function onInputKeyDown(e) { se.handleInputKeyDown(onDoSendAction, e); }
    input.addEventListener('keydown', onInputKeyDown);
    function onSendBtnClick() { se.doSend(chatCtx, chatCtx.launchRevision); }
    sendBtn.addEventListener('click', onSendBtnClick);
    if (micBtn) {
      if (typeof window.registerDictationUI === 'function') {
        window.registerDictationUI(
          micBtn,
          input,
          onInputTextChange,
          container.querySelector('.cr-dictation-status'),
          container.querySelector('.cr-mic-language')
        );
      }
      function onMicBtnClick() {
        if (typeof window.toggleDictation === 'function') {
          window.toggleDictation();
        }
      }
      function onMicBtnKeyDown(e) {
        if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          var hasComposerPayload = Boolean((input && input.value && input.value.trim()) || chatCtx.pendingImage || chatCtx.files?.length);
          if (hasComposerPayload) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) se.doSend(chatCtx);
          }
        }
      }
      micBtn.addEventListener('click', onMicBtnClick);
      micBtn.addEventListener('keydown', onMicBtnKeyDown);
    }

    if (typeof window.registerTtsUI === 'function') {
      window.registerTtsUI({
        bannerEl: ttsBanner,
        textEl: ttsTextEl,
        muteBtnEl: ttsMuteBtn,
        stopBtnEl: ttsStopBtn
      });
    }
    if (ttsMuteBtn) {
      function onBannerTtsMuteClick() {
        if (typeof window.toggleTtsMute === 'function') {
          window.toggleTtsMute(convId);
        }
      }
      ttsMuteBtn.addEventListener('click', onBannerTtsMuteClick);
    }
    if (ttsStopBtn) {
      function onBannerTtsStopClick() {
        if (typeof window.stopTtsPlayback === 'function') {
          window.stopTtsPlayback(convId);
        }
      }
      ttsStopBtn.addEventListener('click', onBannerTtsStopClick);
    }

    if (stopBtn) {
      function onStopBtnClick() { se.handleStopButtonClick(chatCtx); }
      stopBtn.addEventListener('click', onStopBtnClick);
    }

    function onInputPaste(e) { se.handleInputPaste(chatCtx, e); }
    input.addEventListener('paste', onInputPaste);
    function onAttachClick() { se.handleAttachClick(fileInput); }
    attachBtn.addEventListener('click', onAttachClick);
    function onFileInputChange(e) { se.handleFileInputChange(chatCtx, e); }
    fileInput.addEventListener('change', onFileInputChange);
    if (clearImg) {
      function onClearImgClick() { se.handleClearImgClick(chatCtx); }
      clearImg.addEventListener('click', onClearImgClick);
    }

    function handleMsgListCodeCopy(evt) {
      if (!evt || !evt.target) return;
      var copyBtn = evt.target.closest ? evt.target.closest('.md-code-copy-btn') : null;
      if (copyBtn) {
        var codeToCopy = decodeURIComponent(copyBtn.getAttribute('data-code') || '');
        if (navigator.clipboard && codeToCopy) {
          function onClipSuccess() {
            copyBtn.classList.add('md-copied');
            function onRemoveCopied() {
              copyBtn.classList.remove('md-copied');
            }
            setTimeout(onRemoveCopied, 1500);
          }
          navigator.clipboard.writeText(codeToCopy).then(onClipSuccess);
        }
      }
    }
    msgList.addEventListener('click', handleMsgListCodeCopy);

    function handleMsgListMessageCopy(evt) {
      if (!evt || !evt.target) return;
      var copyBtn = evt.target.closest ? evt.target.closest('.cr-msg-copy-btn') : null;
      if (copyBtn) {
        cx.handleCopyButtonClick(evt);
      }
    }
    msgList.addEventListener('click', handleMsgListMessageCopy);

    function handleMsgListSummaryClick(evt) {
      if (!evt || !evt.target) return;
      var summary = evt.target.closest ? evt.target.closest('summary') : null;
      if (!summary) return;
      var details = summary.closest('details');
      if (!details) return;
      var group = details.closest('.cr-tool-group');
      if (group && chatCtx.S.isStreaming) group.dataset.runInspected = '1';
      if (details.open) {
        delete details.dataset.userOpened;
        details.dataset.userClosed = 'true';
      } else {
        details.dataset.userOpened = 'true';
        delete details.dataset.userClosed;
      }
    }
    msgList.addEventListener('click', handleMsgListSummaryClick);

    var usageBadge = container.querySelector('.cr-usage-badge');
    var usageCard  = container.querySelector('.cr-usage-card');
    var usageCloseBtn = container.querySelector('.cr-usage-close-btn');

    function handleBadgeClick(evt) {
      evt.stopPropagation();
      if (usageCard) {
        usageCard.classList.toggle('cr-usage-card--open');
        if (usageCard.classList.contains('cr-usage-card--open')) {
          cx.updateUsageDisplay(chatCtx, S.sessionUsage || (chatCtx.conversation && chatCtx.conversation.usage) || {});
        }
      }
    }

    function handleCloseUsageCard(evt) {
      evt.stopPropagation();
      if (usageCard) {
        usageCard.classList.remove('cr-usage-card--open');
      }
    }

    if (usageBadge && usageCard) {
      usageBadge.addEventListener('click', handleBadgeClick);
    }
    if (usageCloseBtn) {
      usageCloseBtn.addEventListener('click', handleCloseUsageCard);
    }
    if (!window._crUsageDocListenerAttached) {
      window._crUsageDocListenerAttached = true;
      document.addEventListener('click', function handleGlobalUsageOutsideClick(evt) {
        var openCard = document.querySelector('.cr-usage-card.cr-usage-card--open');
        if (!openCard) return;
        var wrapper = openCard.closest('.cr-usage-wrapper');
        var badge = wrapper ? wrapper.querySelector('.cr-usage-badge') : null;
        if (!openCard.contains(evt.target) && (!badge || !badge.contains(evt.target))) {
          openCard.classList.remove('cr-usage-card--open');
        }
      });
    }

    var compactBtn = container.querySelector('#cr-compact-btn');
    if (compactBtn) {
      function handleCompactClick() {
        var hint = container.querySelector('.cr-compact-result');
        if (chatCtx.S?.isStreaming || !(chatCtx.conversation?.messages?.length >= 2)) {
          if (hint) hint.textContent = chatCtx.S?.isStreaming ? 'Wait for the current reply to finish.' : 'Complete a chat turn before compacting.';
          return;
        }
        if (window.VSCODE_API) {
          if (hint) hint.textContent = '';
          var operationId = crypto.randomUUID();
          var conversationId = chatCtx.convId;
          compact.update({ operationId, conversationId, active: true }, chatCtx);
          try {
            window.VSCODE_API.postMessage({
              type: 'compactConversation', operationId,
              conversationId, model: ds.getDashboardModel() || chatCtx.model,
              provider: ds.getDashboardProvider(),
              contextWindow: cx.getModelContextMetadataLimit(ds.getDashboardModel() || chatCtx.model),
              messages: chatCtx.conversation.messages
            });
          } catch {
            compact.update({ operationId, conversationId, active: false }, chatCtx);
            if (hint) hint.textContent = 'Could not start compaction. Reconnect to CodeRun.';
          }
        } else {
          if (hint) hint.textContent = 'Reconnect to CodeRun to compact this chat.';
        }
      }
      compactBtn.addEventListener('click', handleCompactClick);
    }

    if (prevStreamCtx && prevStreamCtx.S && prevStreamCtx.S.isStreaming) {
      S.runId = prevStreamCtx.S.runId;
      S.lastEventSequence = prevStreamCtx.S.lastEventSequence;
      S.fullThinking = prevStreamCtx.S.fullThinking || '';
      S.thinkText = prevStreamCtx.S.thinkText || '';
      S.fullResponse = prevStreamCtx.S.fullResponse || '';
      S.contentText = prevStreamCtx.S.contentText || '';
      S.iterationCount = prevStreamCtx.S.iterationCount || 0;
      S._toolCalls = Array.isArray(prevStreamCtx.S._toolCalls) ? prevStreamCtx.S._toolCalls.slice() : [];
      S.media = prevStreamCtx.S.media || null;
      var reusedActiveBody = hp.mountedTurn(msgList, hp.lastPrompt(conversation)) || cb.findTrailingBotBody(msgList);
      S.botBody = reusedActiveBody || cb.appendBotWrapper(msgList);
      hp.bindTurn(S.botBody, hp.lastPrompt(conversation), chatCtx.convId);
      if (reusedActiveBody && typeof reusedActiveBody.querySelector === 'function') {
        var staleFooter = reusedActiveBody.querySelector('.cr-bot-footer');
        if (staleFooter && staleFooter.parentNode) staleFooter.parentNode.removeChild(staleFooter);
      }
      if (S.thinkText) {
        var existingThinkPres = typeof S.botBody.querySelectorAll === 'function' ? S.botBody.querySelectorAll('.cr-think-pre') : [];
        var lastThinkPre = existingThinkPres.length > 0 ? existingThinkPres[existingThinkPres.length - 1] : null;
        if (!lastThinkPre || lastThinkPre.textContent !== S.thinkText) {
          cb.ensureThinkBlock(S);
          if (S.thinkPre) S.thinkPre.textContent = S.thinkText;
        }
      }
      var restoreContentText = reusedActiveBody ? (S.contentText || '') : (S.fullResponse || '');
      if (restoreContentText) {
        var existingContentBlocks = typeof S.botBody.querySelectorAll === 'function' ? S.botBody.querySelectorAll('.cr-content-block') : [];
        var lastContentEl = existingContentBlocks.length > 0 ? existingContentBlocks[existingContentBlocks.length - 1] : null;
        var alreadyShown = Boolean(lastContentEl && lastContentEl.dataset && lastContentEl.dataset.rawContent === restoreContentText);
        if (!alreadyShown) {
          var restoredContentDiv = cb.appendContentBlock(S.botBody);
          restoredContentDiv.innerHTML = cx.md(restoreContentText);
          restoredContentDiv.dataset.rawContent = restoreContentText;
          S.contentDiv = S.contentText ? restoredContentDiv : null;
        } else {
          S.contentDiv = S.contentText ? lastContentEl : null;
        }
      }
      cb.showCallingIndicator(S, cb.resolveCurrentModel(chatCtx, {}));
      se.setStreaming(chatCtx, true);
      for (var diff of chatCtx.pendingDiffs?.values() || []) df.appendDiffCard(chatCtx, S.botBody, diff);
      for (var pending of chatCtx.permissionQueue) {
        if (!pending.isSubagentTool && pending.toolCallId) {
          pm.appendPermissionRequestBlock(chatCtx, S.botBody, pending.tool, pending.args, pending.toolCallId, pending.ownerSessionId, pending.requestId);
        }
      }
      pm.updateAgentControlsPanel(chatCtx);
      function routeReboundChatEvent(ev) {
        var targetId = (ev && (ev.rootSessionId || ev.parentSessionId || ev.conversationId || ev.sessionId)) || '';
        var reg = window._chatCtxRegistry || {};
        if (targetId && !reg[targetId]) return;
        var resolvedCtx = reg[targetId] || window._activeChatCtx || chatCtx;
        se.handleActiveChatStream(resolvedCtx, ev);
      }
      window.activeChatStreamCallback = routeReboundChatEvent;
      cx.scrollBottom(msgList, true);
    }

    // Detached DOM trees are needed only while their chat is streaming.
    for (var key of Object.keys(window._chatCtxRegistry)) {
      if (key !== convId && !window._chatCtxRegistry[key]?.S?.isStreaming) delete window._chatCtxRegistry[key];
    }
    window._chatCtxRegistry[convId] = chatCtx;
    window._activeChatCtx = chatCtx;
    compact.render(chatCtx);
    cpick.mountPermissionPicker(chatCtx);
    mn.syncChatModel(chatCtx, ds.getDashboardModel() || chatCtx.model);
    sc.showCommitState(chatCtx, chatCtx.S.commitState);
    cx.syncShortcutHints(container);
  } catch (e) {
    console.error("[CHATSPACE] Error inside renderChatSpace:", e);
  }
}

// Re-sync the active chat context bar whenever the selected model or usage changes.
export function refreshActiveChatUsage() {
  var activeCtx = window._activeChatCtx;
  if (!activeCtx || !activeCtx.S || !activeCtx.S.sessionUsage) return;
  var selectedModel = typeof window.getDashboardModel === 'function' ? window.getDashboardModel() : '';
  var selectedProvider = ds.getDashboardProvider();
  if (selectedModel && (selectedModel !== activeCtx.model || selectedProvider !== activeCtx.limitProvider ||
      cx.getModelContextMetadataLimit(selectedModel) !== activeCtx.metadataLimit)) {
    activeCtx.limitProvider = selectedProvider;
    activeCtx.metadataLimit = cx.getModelContextMetadataLimit(selectedModel);
    activeCtx.model = selectedModel;
    if (activeCtx.conversation) {
      activeCtx.conversation.model = selectedModel;
    }
    var nextLimit = cx.getModelContextLimit(selectedModel);
    activeCtx.S.sessionUsage = Object.assign({}, activeCtx.S.sessionUsage, { context_limit: nextLimit });
    if (activeCtx.S.turnStartUsage) {
      activeCtx.S.turnStartUsage = Object.assign({}, activeCtx.S.turnStartUsage, { context_limit: nextLimit });
    }
    if (activeCtx.conversation) {
      activeCtx.conversation.usage = activeCtx.S.sessionUsage;
    }
  }
  cx.updateUsageDisplay(activeCtx, activeCtx.S.sessionUsage);
}

export function registerChatHooks() {
  cx.hooks.doSend = se.doSend;
  cx.hooks.doContinue = se.doContinue;
  cx.hooks.updateAgentControlsPanel = pm.updateAgentControlsPanel;
  cx.hooks.handleWelcomeAction = cb.handleWelcomeAction;
  cx.hooks.handleEvent = se.handleEvent;
  cx.hooks.loadHistory = hl.loadHistory;
  if (typeof window !== 'undefined') {
    window.prependOlderHistoryTurns = hl.prependOlderHistoryTurns;
    window.appendNewerHistoryTurns = hl.appendNewerHistoryTurns;
  }
  cx.hooks.resolvePermissionItem = pm.resolvePermissionItem;
  cx.hooks.setDiffCardStatus = df.setDiffCardStatus;
  cx.hooks.setStreaming = se.setStreaming;
  cx.hooks.handleInputTextChange = se.handleInputTextChange;
}
