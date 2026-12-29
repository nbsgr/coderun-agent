// questionBannerRenderer.js
// Renders interactive ask_question banners above the chat composer and submits answers.
// Pure functions, traditional function declarations only.

import * as cx from '../chats/chatContextState.js';

// ==========================================
// INTERACTIVE QUESTION BANNER RENDERER
// ==========================================

export function renderQuestionBanner(chatCtx, questionData) {
  var banner = chatCtx.questionBanner;
  if (!banner) return;

  var qId = questionData.id || ('q_' + Date.now());
  // Concurrent subagents share one banner. Preserve the active answer while others wait.
  if (banner.dataset.questionId) {
    if (banner.dataset.questionId === qId) return;
    if (!chatCtx.questionQueue) chatCtx.questionQueue = new Map();
    chatCtx.questionQueue.set(qId, { ...questionData, id: qId });
    return;
  }
  var qText = questionData.question || 'Please answer the following question:';
  var rawOptions = Array.isArray(questionData.options) ? questionData.options : [];

  // Parse options: handle both objects { label, description } and plain strings
  var parsedOptions = [];
  for (var oi = 0; oi < rawOptions.length; oi++) {
    var item = rawOptions[oi];
    if (typeof item === 'string') {
      var cleanLabel = item.replace(/^Option\s*\d+\s*:\s*/i, '').trim();
      parsedOptions.push({
        label: cleanLabel || item,
        description: ''
      });
    } else if (item && typeof item === 'object') {
      parsedOptions.push({
        label: item.label || item.title || item.name || '',
        description: item.description || item.detail || ''
      });
    }
  }

  banner.dataset.questionId = qId;
  banner.style.display = 'block';

  var optionsHtml = '';
  if (parsedOptions.length > 0) {
    optionsHtml += '<div class="cr-question-options-list">';
    for (var pi = 0; pi < parsedOptions.length; pi++) {
      var opt = parsedOptions[pi];
      var descHtml = opt.description ? '<div class="cr-question-opt-desc">' + cx.esc(opt.description) + '</div>' : '';
      optionsHtml +=
        '<div class="cr-question-option-item" data-val="' + cx.esc(opt.label) + '">' +
          '<div class="cr-question-radio-circle"><div class="cr-question-radio-dot"></div></div>' +
          '<div class="cr-question-opt-content">' +
            '<div class="cr-question-opt-label">' + cx.esc(opt.label) + '</div>' +
            descHtml +
          '</div>' +
        '</div>';
    }
    optionsHtml += '</div>';
  }

  var customInputHtml =
    '<div class="cr-question-custom-row">' +
      '<input type="text" class="cr-question-custom-input" placeholder="Type your answer here..." />' +
      '<button type="button" class="cr-question-submit-btn">' +
        '<svg class="cr-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>' +
        '<span>Submit</span>' +
      '</button>' +
    '</div>';

  var badgeTitle = 'CLARIFICATION NEEDED';
  var subagentName = questionData.subagentName || (questionData.agentType === 'subagent' && questionData.agentName ? questionData.agentName : null);
  if (subagentName) {
    badgeTitle = 'CLARIFICATION NEEDED — [SUBAGENT: ' + cx.esc(subagentName) + ']';
  }

  banner.innerHTML =
    '<div class="cr-question-card">' +
      '<div class="cr-question-card-header">' +
        '<div class="cr-question-badge-icon">?</div>' +
        '<div class="cr-question-header-text">' +
          '<div class="cr-question-badge-title">' + badgeTitle + '</div>' +
          '<div class="cr-question-text">' + cx.esc(qText) + '</div>' +
        '</div>' +
      '</div>' +
      optionsHtml +
      customInputHtml +
    '</div>';

  var optionItems = banner.querySelectorAll('.cr-question-option-item');
  for (var ci = 0; ci < optionItems.length; ci++) {
    function onOptionItemClick(evt) {
      var targetEl = evt.currentTarget;
      var allItems = banner.querySelectorAll('.cr-question-option-item');
      for (var k = 0; k < allItems.length; k++) {
        allItems[k].classList.remove('selected');
      }
      targetEl.classList.add('selected');
      var val = targetEl.getAttribute('data-val');
      // Submit after visual selection feedback
      setTimeout(function onSelectionSubmit() {
        submitQuestionAnswer(chatCtx, qId, val, qText);
      }, 120);
    }
    optionItems[ci].onclick = onOptionItemClick;
  }

  var submitBtn = banner.querySelector('.cr-question-submit-btn');
  var customInput = banner.querySelector('.cr-question-custom-input');
  if (submitBtn && customInput) {
    function onSubmitClick() {
      var val = customInput.value.trim();
      if (!val) return;
      submitQuestionAnswer(chatCtx, qId, val, qText);
    }
    submitBtn.onclick = onSubmitClick;

    function onInputKeyDown(e) {
      if (e.key === 'Enter' && !e.isComposing) {
        e.stopPropagation();
        e.preventDefault();
        onSubmitClick();
      }
    }
    customInput.onkeydown = onInputKeyDown;
    setTimeout(function onFocusCustom() {
      if (banner.dataset.questionId === qId) customInput.focus();
    }, 60);
  }

  cx.syncShortcutHints(banner);
  cx.scrollBottom(chatCtx.msgList);
}

function submitQuestionAnswer(chatCtx, questionId, answer, originalQuestion) {
  if (!chatCtx || !window.VSCODE_API) return;
  var banner = chatCtx.questionBanner;
  if (!banner || banner.style.display === 'none') return;
  if (banner.dataset.questionId && questionId && banner.dataset.questionId !== questionId) return;

  window.VSCODE_API.postMessage({
    type: 'questionResponse',
    questionId: questionId,
    answer: answer,
    sessionId: chatCtx.convId
  });

  clearQuestionBanner(chatCtx, questionId);

  // Append compact user response chip in bot message so conversation reflects user's decision
  var targetContainer = (chatCtx.S && chatCtx.S.botBody) ? chatCtx.S.botBody : chatCtx.msgList;
  if (targetContainer) {
    var respBox = cx.mk('div', 'cr-question-resolved-chip');
    respBox.innerHTML = '<strong>' + cx.esc(originalQuestion) + '</strong><br/>↳ <em>' + cx.esc(answer) + '</em>';
    targetContainer.appendChild(respBox);
    cx.scrollBottom(chatCtx.msgList);
  }
}

export function clearQuestionBanner(chatCtx, expectedQuestionId) {
  if (!chatCtx) return;
  var banner = chatCtx.questionBanner;
  if (!banner) return;
  var queue = chatCtx.questionQueue;
  if (!expectedQuestionId) queue?.clear();
  if (expectedQuestionId && banner.dataset.questionId !== expectedQuestionId) {
    queue?.delete(expectedQuestionId);
    return;
  }
  var wasVisible = banner.style.display !== 'none';
  banner.style.display = 'none';
  banner.innerHTML = '';
  banner.dataset.questionId = '';
  if (queue?.size) {
    var next = queue.values().next().value;
    queue.delete(next.id);
    renderQuestionBanner(chatCtx, next);
    return;
  }
  if (wasVisible && chatCtx.msgList) {
    cx.scrollBottom(chatCtx.msgList);
  }
}
