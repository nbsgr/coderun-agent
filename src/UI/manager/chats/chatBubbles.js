// chatBubbles.js
// Renders welcome screen hero cards, user/bot bubbles, thinking blocks, sources, and continue bars.
// Pure functions, traditional function declarations only.

import * as mn from '../models/chatModelNotice.js';
import * as ds from '../dashboard/dashboardState.js';
import * as cx from './chatContextState.js';

// ==========================================
// CHAT MESSAGE BUBBLES, WELCOME SCREEN & BLOCKS
// ==========================================

function handleWelcomeAvatarError(img) {
  if (!img) return;
  if (window.CODERUN_LOGO_URI && img.src !== window.CODERUN_LOGO_URI) {
    img.src = window.CODERUN_LOGO_URI;
    return;
  }
  var wrapper = img.parentNode;
  if (wrapper) {
    img.style.display = 'none';
    var existingSvg = wrapper.querySelector('.cr-welcome-avatar-svg');
    if (!existingSvg) {
      var svgWrap = document.createElement('div');
      svgWrap.className = 'cr-welcome-avatar-svg';
      svgWrap.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7H4a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM7 14v2a1 1 0 1 0 2 0v-2H7zm8 0v2a1 1 0 1 0 2 0v-2h-2zM5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1H5v1z"/></svg>';
      wrapper.appendChild(svgWrap);
    }
  }
}

export function handleWelcomeAction(chatCtx, promptText) {
  if (!chatCtx || !chatCtx.input) return;
  chatCtx.input.value = promptText;
  cx.hooks.handleInputTextChange(chatCtx.input, chatCtx.charCount, chatCtx.sendBtn);
  chatCtx.input.focus();
  if (typeof chatCtx.input.setSelectionRange === 'function') {
    var len = chatCtx.input.value.length;
    chatCtx.input.setSelectionRange(len, len);
  }
}

export function renderWelcomeScreen(chatCtx, msgList) {
  if (!msgList) return;
  var botAvatarSrc = (window.CODERUN_LOGO_URI || window.CODERUN_BOT_AVATAR || 'bot-avatar.jpg');
  var wrap = document.createElement('div');
  wrap.className = 'cr-welcome-screen';
  wrap.innerHTML = 
    '<div class="cr-welcome-container">' +
      '<div class="cr-welcome-hero">' +
        '<div class="cr-welcome-avatar-wrapper">' +
          '<div class="cr-welcome-avatar-glow"></div>' +
          '<img class="cr-welcome-avatar-img" src="' + cx.esc(botAvatarSrc) + '" alt="CodeRun Logo"/>' +
        '</div>' +
        '<h1 class="cr-welcome-title">Welcome to <span class="cr-welcome-brand">CodeRun</span></h1>' +
        '<p class="cr-welcome-subtitle">Your intelligent coding companion</p>' +
      '</div>' +
      '<div class="cr-welcome-capabilities">' +
        '<button type="button" class="cr-welcome-cap-card" data-prompt="Write code for ">' +
          '<div class="cr-welcome-cap-icon-box cr-cap-icon-code">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>' +
          '</div>' +
          '<span class="cr-welcome-cap-label">Write Code</span>' +
        '</button>' +
        '<button type="button" class="cr-welcome-cap-card" data-prompt="Explain this code: ">' +
          '<div class="cr-welcome-cap-icon-box cr-cap-icon-explain">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>' +
          '</div>' +
          '<span class="cr-welcome-cap-label">Explain</span>' +
        '</button>' +
        '<button type="button" class="cr-welcome-cap-card" data-prompt="Build a ">' +
          '<div class="cr-welcome-cap-icon-box cr-cap-icon-build">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8L19 13"/><circle cx="15" cy="9" r="1"/><path d="M17.8 6.2L19 5"/><path d="M3 21l9-9"/><path d="M12.2 6.2L11 5"/></svg>' +
          '</div>' +
          '<span class="cr-welcome-cap-label">Build</span>' +
        '</button>' +
        '<button type="button" class="cr-welcome-cap-card" data-prompt="Write a script to automate ">' +
          '<div class="cr-welcome-cap-icon-box cr-cap-icon-automate">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>' +
          '</div>' +
          '<span class="cr-welcome-cap-label">Automate</span>' +
        '</button>' +
      '</div>' +
      '<div class="cr-welcome-divider">' +
        '<span class="cr-welcome-divider-line"></span>' +
        '<span class="cr-welcome-divider-text">Try asking something like</span>' +
        '<span class="cr-welcome-divider-line"></span>' +
      '</div>' +
      '<div class="cr-welcome-prompts-grid">' +
        '<button type="button" class="cr-welcome-prompt-card" data-prompt="Create a React login page">' +
          '<div class="cr-prompt-icon-box cr-prompt-icon-code">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>' +
          '</div>' +
          '<span class="cr-prompt-text">Create a React login page</span>' +
          '<div class="cr-prompt-arrow">' +
            '<svg class="cr-welcome-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>' +
          '</div>' +
        '</button>' +
        '<button type="button" class="cr-welcome-prompt-card" data-prompt="Find and fix bugs in my code">' +
          '<div class="cr-prompt-icon-box cr-prompt-icon-bug">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="8" height="14" x="8" y="6" rx="4"/><path d="m19 7-3 2"/><path d="m5 7 3 2"/><path d="m19 19-3-2"/><path d="m5 19 3-2"/><path d="M20 13h-4"/><path d="M4 13h4"/><path d="m10 4 1 2"/><path d="m14 4-1 2"/></svg>' +
          '</div>' +
          '<span class="cr-prompt-text">Find and fix bugs in my code</span>' +
          '<div class="cr-prompt-arrow">' +
            '<svg class="cr-welcome-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>' +
          '</div>' +
        '</button>' +
        '<button type="button" class="cr-welcome-prompt-card" data-prompt="Explain this code to me">' +
          '<div class="cr-prompt-icon-box cr-prompt-icon-explain">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>' +
          '</div>' +
          '<span class="cr-prompt-text">Explain this code to me</span>' +
          '<div class="cr-prompt-arrow">' +
            '<svg class="cr-welcome-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>' +
          '</div>' +
        '</button>' +
        '<button type="button" class="cr-welcome-prompt-card" data-prompt="Write a script to automate this task">' +
          '<div class="cr-prompt-icon-box cr-prompt-icon-term">' +
            '<svg class="cr-welcome-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>' +
          '</div>' +
          '<span class="cr-prompt-text">Write a script to automate this task</span>' +
          '<div class="cr-prompt-arrow">' +
            '<svg class="cr-welcome-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>' +
          '</div>' +
        '</button>' +
      '</div>' +
      '<div class="cr-welcome-tip">' +
        '<div class="cr-welcome-tip-icon">' +
          '<svg class="cr-welcome-svg cr-bulb-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5.76.76 1.23 1.52 1.41 2.5"/></svg>' +
        '</div>' +
        '<div class="cr-welcome-tip-text">' +
          '<strong>Tip:</strong> You can ask anything \u2014 code, explanations, debugging, or even project ideas!' +
        '</div>' +
      '</div>' +
    '</div>';

  var avatarImg = wrap.querySelector('.cr-welcome-avatar-img');
  if (avatarImg) {
    function onAvatarError() {
      handleWelcomeAvatarError(avatarImg);
    }
    avatarImg.addEventListener('error', onAvatarError);
  }

  function onWelcomeCardClick(e) {
    var btn = e.target.closest('button[data-prompt]');
    if (!btn) return;
    var prompt = btn.getAttribute('data-prompt');
    if (prompt) {
      handleWelcomeAction(chatCtx, prompt);
    }
  }
  wrap.addEventListener('click', onWelcomeCardClick);

  msgList.appendChild(wrap);
  msgList.scrollTop = 0;
}

function handleUserAvatarError() {
  this.parentNode.textContent = 'U';
}

export function appendUserBubble(msgList, text, imgB64, timestamp) {
  if (!msgList) return null;
  var welcome = msgList.querySelector('.cr-welcome-screen');
  if (welcome) welcome.remove();
  var row = cx.mk('div', 'cr-row cr-row--user');
  var bub = cx.mk('div', 'cr-user-bubble');
  for (var imageData of Array.isArray(imgB64) ? imgB64 : (imgB64 ? [imgB64] : [])) {
    var img = cx.mk('img', 'cr-attach-thumb');
    img.src = String(imageData).startsWith('data:') ? imageData : 'data:image/png;base64,' + imageData;
    img.alt = 'attachment';
    bub.appendChild(img);
  }
  if (text) {
    var sp = cx.mk('span', 'cr-user-text');
    sp.textContent = text;
    bub.appendChild(sp);
  }
  var footer = cx.mk('div', 'cr-user-footer');

  if (text) {
    var copyBtn = cx.mk('button', 'cr-msg-copy-btn cr-user-copy-btn');
    copyBtn.type = 'button';
    copyBtn.title = 'Copy message';
    copyBtn.setAttribute('aria-label', 'Copy message');
    copyBtn.setAttribute('data-copy-text', text);
    copyBtn.innerHTML = cx.I.copy + '<span class="cr-copy-btn-label">Copy</span>';
    footer.appendChild(copyBtn);
  }

  var ts = cx.mk('span', 'cr-msg-time');
  ts.textContent = timestamp === null ? '' : cx.formatTime(timestamp || Date.now());
  footer.appendChild(ts);

  bub.appendChild(footer);
  row.appendChild(bub);
  var uAv = cx.mk('div', 'cr-user-avatar');
  var userAvatar = document.createElement('img');
  userAvatar.className = 'cr-user-avatar-img';
  userAvatar.src = window.CODERUN_USER_AVATAR || 'user-avatar.svg';
  userAvatar.alt = 'User';
  userAvatar.onerror = handleUserAvatarError;
  uAv.appendChild(userAvatar);
  row.appendChild(uAv);
  msgList.appendChild(row);
  return row;
}

export function appendBotCopyButton(body, text, timestamp) {
  if (!body) return null;
  var existingFooter = body.querySelector('.cr-bot-footer');
  var existingBtn = existingFooter ? existingFooter.querySelector('.cr-bot-copy-btn') : null;
  var existingTime = existingFooter ? existingFooter.querySelector('.cr-msg-time') : null;
  if (existingBtn) {
    if (text) {
      existingBtn.setAttribute('data-copy-text', text);
    }
    if (existingTime) {
      if (timestamp) {
        existingTime.textContent = cx.formatTime(timestamp);
      } else if (!existingTime.textContent) {
        existingTime.textContent = cx.formatTime(Date.now());
      }
    }
    if (body.lastElementChild !== existingFooter) {
      body.appendChild(existingFooter);
    }
    return existingFooter;
  }

  var hasContent = (text && String(text).trim().length > 0) || (body.querySelector('.cr-content-block') !== null);
  if (!hasContent) {
    return null;
  }

  var footer = cx.mk('div', 'cr-bot-footer');
  var copyBtn = cx.mk('button', 'cr-msg-copy-btn cr-bot-copy-btn');
  copyBtn.type = 'button';
  copyBtn.title = 'Copy response';
  copyBtn.setAttribute('aria-label', 'Copy response');
  if (text) {
    copyBtn.setAttribute('data-copy-text', text);
  }
  copyBtn.innerHTML = cx.I.copy + '<span class="cr-copy-btn-label">Copy</span>';
  footer.appendChild(copyBtn);

  var ts = cx.mk('span', 'cr-msg-time cr-bot-time');
  ts.textContent = timestamp === null ? '' : cx.formatTime(timestamp || Date.now());
  footer.appendChild(ts);

  body.appendChild(footer);
  return footer;
}

// Read classes from both real DOM nodes and lightweight test doubles.
function hasCssClass(el, cls) {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === 'function') {
    return el.classList.contains(cls);
  }
  var raw = typeof el.className === 'string' ? el.className : '';
  return raw ? raw.split(/\s+/).indexOf(cls) !== -1 : false;
}

// Toggle a class only when the supplied node supports the DOM classList API.
function setCssClass(el, cls, enabled) {
  if (!el || !el.classList) return;
  if (enabled && typeof el.classList.add === 'function') {
    el.classList.add(cls);
  } else if (!enabled && typeof el.classList.remove === 'function') {
    el.classList.remove(cls);
  }
}

// Return the trailing rendered bot bubble body (unwrapping sliding-window chunks) so continuations stay unified
export function findTrailingBotBody(msgList) {
  if (!msgList || !msgList.children) return null;
  var kids = msgList.children;
  for (var i = kids.length - 1; i >= 0; i--) {
    var el = kids[i];
    if (!el) continue;
    if (hasCssClass(el, 'cr-window-bottom-spacer') || hasCssClass(el, 'cr-window-top-spacer')) {
      continue;
    }
    var targetRow = el;
    if (hasCssClass(el, 'cr-window-chunk') && el.children) {
      targetRow = null;
      for (var ci = el.children.length - 1; ci >= 0; ci--) {
        if (el.children[ci]) {
          targetRow = el.children[ci];
          break;
        }
      }
    }
    if (!targetRow || !hasCssClass(targetRow, 'cr-row--bot')) {
      return null;
    }
    return typeof targetRow.querySelector === 'function' ? targetRow.querySelector('.cr-bot-body') : null;
  }
  return null;
}

// Mark consecutive .cr-row--bot rows without an intervening user turn so chunk boundaries look like one response
export function syncContinuationBotRows(msgList) {
  if (!msgList || !msgList.children) return 0;
  var markedCount = 0;
  var prevWasBot = false;
  var previousBotRow = null;

  // Flatten window chunks while preserving chronological row order.
  function visitNode(node) {
    if (!node) return;
    if (hasCssClass(node, 'cr-window-chunk') && node.children) {
      for (var ci = 0; ci < node.children.length; ci++) {
        visitNode(node.children[ci]);
      }
      return;
    }
    if (hasCssClass(node, 'cr-row--bot')) {
      setCssClass(node, 'cr-row--bot-cont-next', false);
      if (prevWasBot) {
        setCssClass(node, 'cr-row--bot-cont', true);
        setCssClass(previousBotRow, 'cr-row--bot-cont-next', true);
        markedCount += 1;
      } else {
        setCssClass(node, 'cr-row--bot-cont', false);
      }
      prevWasBot = true;
      previousBotRow = node;
      return;
    }
    if (hasCssClass(node, 'cr-row--user') || hasCssClass(node, 'cr-compact-checkpoint')) {
      prevWasBot = false;
      previousBotRow = null;
    }
  }

  for (var i = 0; i < msgList.children.length; i++) {
    visitNode(msgList.children[i]);
  }
  return markedCount;
}

export function appendBotWrapper(msgList) {
  if (!msgList) return null;
  var welcome = msgList.querySelector('.cr-welcome-screen');
  if (welcome) welcome.remove();
  var row = cx.mk('div', 'cr-row cr-row--bot');
  var av = cx.mk('div', 'cr-bot-avatar');
  av.innerHTML = cx.I.bot;
  var body = cx.mk('div', 'cr-bot-body');
  row.appendChild(av);
  row.appendChild(body);
  msgList.appendChild(row);
  syncContinuationBotRows(msgList);
  return body;
}

export function removeTyping(body) {
  if (!body) return;
  var t = body.querySelector('.cr-typing');
  if (t && t.parentNode) t.parentNode.removeChild(t);
}

export function resolveCurrentModel(chatCtx, ev) {
  if (ev && ev.model) return ev.model;
  if (window.getDashboardModel) {
    var dm = window.getDashboardModel();
    if (dm) return dm;
  }
  if (window.currentModel) return window.currentModel;
  if (chatCtx) {
    if (chatCtx.model) return chatCtx.model;
    if (chatCtx.conversation && chatCtx.conversation.model) return chatCtx.conversation.model;
  }
  return 'model';
}

export function showRequestIndicator(S, modelName, provider) {
  if (ds.getPromptModality(modelName, provider) === 'image') {
    showImageIndicator(S);
    return;
  }
  showCallingIndicator(S, modelName);
}

// Reuse the turn's indicator slot so stop, errors and chat cleanup remove it.
export function showImageIndicator(S) {
  if (!S?.botBody || S.botBody.querySelector('.cr-image-pending')) return;
  removeTyping(S.botBody);
  removeCallingIndicator(S);
  cx.clearStatusLines(S);
  var panel = cx.mk('div', 'cr-image-pending');
  panel.setAttribute('role', 'status');
  panel.innerHTML =
    '<svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6">' +
    '<path d="M17 7H9a5 5 0 0 0-5 5v14a5 5 0 0 0 5 5h15a5 5 0 0 0 5-5v-8"/>' +
    '<circle cx="12" cy="15" r="2.5"/><path d="m5 28 6-5a3 3 0 0 1 4 0l2 2 5-5a3 3 0 0 1 4 0l3 3"/>' +
    '<path class="cr-image-spark" fill="currentColor" stroke="none" d="M26 1Q27 8 34 9Q27 10 26 17Q25 10 18 9Q25 8 26 1Z"/></svg>' +
    '<span>Creating image</span>';
  var mosaic = cx.mk('div', 'cr-image-mosaic');
  mosaic.setAttribute('aria-hidden', 'true');
  for (var tile = 0; tile < 60; tile++) {
    var pixel = cx.mk('i');
    var column = tile % 10;
    var row = Math.floor(tile / 10);
    pixel.style.animationDelay = (column * 120 + row * 85 + (tile * 137 % 260) - 2600) + 'ms';
    mosaic.appendChild(pixel);
  }
  panel.appendChild(mosaic);
  S.botBody.appendChild(panel);
  S.callingIndicator = panel;
}

export function showCallingIndicator(S, modelName) {
  if (!S || !S.botBody) return;
  removeTyping(S.botBody);
  if (S.callingIndicator?.parentNode === S.botBody) return;
  var d = cx.mk('div', 'cr-calling-indicator');
  var displayName = modelName || 'model';
  d.innerHTML =
    '<div class="cr-calling-spinner"></div>' +
    '<span class="cr-calling-text">Calling ' + cx.esc(displayName) + ' API...</span>' +
    '<span class="cr-calling-dots"><span></span><span></span><span></span></span>';
  S.botBody.appendChild(d);
  S.callingIndicator = d;
}

export function removeCallingIndicator(S) {
  if (!S) return;
  if (S.callingIndicator) {
    if (S.callingIndicator.parentNode) {
      S.callingIndicator.parentNode.removeChild(S.callingIndicator);
    }
    S.callingIndicator = null;
  }
  if (S.botBody) {
    var indicators = S.botBody.querySelectorAll('.cr-calling-indicator');
    for (var i = 0; i < indicators.length; i++) {
      var el = indicators[i];
      if (el.parentNode) el.parentNode.removeChild(el);
    }
  }
}

export function ensureThinkBlock(S) {
  removeCallingIndicator(S);
  removeTyping(S.botBody);
  cx.closeCurrentContentBlock(S);
  if (!S.thinkBlock) {
    if (S.iterationThinkBlock && S.botBody && S.botBody.contains(S.iterationThinkBlock) && (!S._toolCalls || S._toolCalls.length === 0)) {
      S.thinkBlock = S.iterationThinkBlock;
      S.thinkPre = S.thinkBlock.querySelector('.cr-think-pre');
    } else {
      cx.closeAllOpenCards(S);
      var det = appendThinkBlock(S.botBody);
      if (S.contentDiv && S.contentDiv.parentNode === S.botBody) {
        S.botBody.insertBefore(det, S.contentDiv);
      }
      S.thinkBlock = det;
      S.iterationThinkBlock = S.thinkBlock;
      S.thinkBlock.open = true;
      S.thinkPre = S.thinkBlock.querySelector('.cr-think-pre');
      S.thinkText = '';
      S.iterationThinking = '';
      if (S.fullResponse) {
        var trailingLbl = S.thinkBlock.querySelector('.cr-think-label');
        if (trailingLbl) trailingLbl.textContent = 'Thought process';
      }
    }
  }
  return S.thinkBlock;
}

export function closeThinkBlock(S) {
  if (S && S.thinkBlock) {
    var lbl = S.thinkBlock.querySelector('.cr-think-label');
    if (lbl) lbl.textContent = 'Thought process';
    if (S.thinkBlock.open && S.thinkBlock.dataset.userOpened !== 'true') {
      S.thinkBlock.open = false;
    }
    S.thinkBlock = null;
    S.thinkPre = null;
    S.thinkText = '';
  }
}

export function appendThinkBlock(body) {
  if (!body) return null;
  var det = cx.mk('details', 'cr-think-block');
  det.open = false;
  det.innerHTML =
    '<summary class="cr-think-summary">' +
      cx.I.think +
      '<span class="cr-think-label">Thinking…</span>' +
      '<span class="cr-think-chevron"></span>' +
    '</summary>' +
    '<pre class="cr-think-pre"></pre>';
  body.appendChild(det);
  return det;
}

export function appendContentBlock(body) {
  if (!body) return null;
  var d = cx.mk('div', 'cr-content-block');
  body.appendChild(d);
  return d;
}

function handleSourceChipClick(src, e) {
  e.preventDefault();
  if (window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'openFile', path: src });
  }
}

export function appendSources(body, sources) {
  if (!body || !sources || !sources.length) return;
  var d = cx.mk('div', 'cr-sources');
  var lbl = cx.mk('span', 'cr-sources-lbl');
  lbl.textContent = 'Sources: ';
  d.appendChild(lbl);
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i];
    var a = cx.mk('a', 'cr-source-chip');
    a.innerHTML = cx.I.src + ' <span>' + cx.esc(src) + '</span>';
    a.title = 'Open ' + src;
    function onSourceClick() { handleSourceChipClick(src); }
    a.addEventListener('click', onSourceClick);
    d.appendChild(a);
  }
  body.appendChild(d);
  return d;
}

export function appendContinueButton(chatCtx, parent) {
  if (!parent) return;
  if (typeof parent.querySelector === 'function') {
    var existingWrap = parent.querySelector('.cr-continue-container');
    if (existingWrap && existingWrap.parentNode) return;
    var existingStatus = parent.querySelector('.cr-continue-status');
    if (existingStatus && existingStatus.parentNode) {
      existingStatus.parentNode.removeChild(existingStatus);
    }
  }
  var btnContainer = cx.mk('div', 'cr-continue-container');

  var btnContinue = cx.mk('button', 'cr-btn cr-btn-continue-all');
  btnContinue.type = 'button';
  btnContinue.textContent = 'Continue';
  function onContinueClick() { handleContinueClick(btnContainer, chatCtx); }
  btnContinue.addEventListener('click', onContinueClick);

  var btnQuit = cx.mk('button', 'cr-btn cr-btn-quit-all');
  btnQuit.type = 'button';
  btnQuit.textContent = 'Quit';
  function onQuitClick() { handleQuitClick(btnContainer, chatCtx); }
  btnQuit.addEventListener('click', onQuitClick);

  btnContainer.appendChild(btnContinue);
  btnContainer.appendChild(btnQuit);
  parent.appendChild(btnContainer);
  cx.scrollBottom(chatCtx.msgList);
}

function handleContinueClick(btnContainer, chatCtx) {
  if (chatCtx.S?.isStreaming || chatCtx.modePending) return;
  if (mn.syncChatModel(chatCtx, window.getDashboardModel?.() || chatCtx.model, window.getDashboardProvider?.(), true)) return;
  var parent = btnContainer ? btnContainer.parentNode : null;
  // History replay replaces the live bubble. Resume in the mounted one.
  if (parent && chatCtx.S) chatCtx.S.botBody = parent;
  var statusBadge = cx.mk('div', 'cr-continue-status');
  statusBadge.innerHTML = '<span class="cr-continue-status-icon">↻</span><span>Continue</span>';
  if (parent) {
    parent.replaceChild(statusBadge, btnContainer);
  } else if (btnContainer) {
    btnContainer.remove();
  }
  cx.hooks.doContinue(chatCtx);
}

function handleQuitClick(btnContainer, chatCtx) {
  if (chatCtx.S?.isStreaming) return;
  var parent = btnContainer ? btnContainer.parentNode : null;
  if (btnContainer) btnContainer.remove();
  if (chatCtx && chatCtx.S) {
    removeCallingIndicator(chatCtx.S);
    removeTyping(chatCtx.S.botBody);
  }
  if (parent && typeof parent.querySelector === 'function' && !parent.querySelector('.cr-stopped-tag')) {
    var stopTag = cx.mk('div', 'cr-stopped-tag');
    stopTag.innerHTML = '<span class="cr-stopped-icon">⏹</span><span>Stopped</span>';
    var footerEl = parent.querySelector('.cr-bot-footer');
    if (footerEl) {
      parent.insertBefore(stopTag, footerEl);
    } else {
      parent.appendChild(stopTag);
    }
  }
  cx.hooks.setStreaming(chatCtx, false);
  if (chatCtx && chatCtx.input && !chatCtx.input.disabled && typeof chatCtx.input.focus === 'function') {
    chatCtx.input.focus();
  }
}
