// chatContextState.js
// Provides shared chat icons, formatting helpers, scroll/flush timers, context limit usage gauges, and hooks.
// Pure functions, traditional function declarations only.

// ==========================================
// CHAT SHARED STATE, SCROLL, USAGE & MEDIA HELPERS
// ==========================================

import * as ds from '../dashboard/dashboardState.js';

export var rawBotAvatar = (typeof window !== 'undefined' && window.CODERUN_BOT_AVATAR) ? String(window.CODERUN_BOT_AVATAR) : 'bot-avatar.jpg';
export var escapedBotAvatar = rawBotAvatar.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export var I = {
  bot: '<img class="cr-bot-avatar-img" src="' + escapedBotAvatar + '" alt="Bot"/>',
  send: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
  mic: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
  volumeOn: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  volumeOff: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>',
  attach: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
  think: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg>',
  tool: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
  check: '<svg class="cr-icon cr-icon--check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
  spin: '<svg class="cr-icon cr-spin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-opacity="0.2"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>',
  err: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><circle cx="12" cy="16" r="0.5" fill="currentColor"/></svg>',
  src: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  close: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  empty: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  stop: '<svg class="cr-icon" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  copy: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  play: '<svg class="cr-icon" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
  file: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  folder: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  terminal: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  chevron: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>',
  wrench: '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
  barChart: '<svg class="cr-icon cr-usage-hdr-icon" viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="11" width="3.5" height="10" rx="1"/><rect x="10.25" y="5" width="3.5" height="16" rx="1"/><rect x="17.5" y="2" width="3.5" height="19" rx="1"/></svg>',
  database: '<svg class="cr-icon cr-metric-icon cr-metric-icon--db" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>',
  arrowUp: '<svg class="cr-icon cr-metric-icon cr-metric-icon--up" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
  arrowDown: '<svg class="cr-icon cr-metric-icon cr-metric-icon--down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
  gear: '<svg class="cr-icon cr-metric-icon cr-metric-icon--gear" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  clock: '<svg class="cr-icon cr-metric-icon cr-metric-icon--clock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
};

export function defaultEsc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
export var esc = (typeof window !== "undefined" && window.sharedEsc) ? window.sharedEsc : defaultEsc;
export function defaultTruncate(s, n) { return s.length > n ? s.substring(0, n) + "…" : s; }
export var truncate = (typeof window !== "undefined" && window.sharedTruncate) ? window.sharedTruncate : defaultTruncate;
export function defaultFormatTime(ts) { if (!ts) return ""; return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
export var formatTime = (typeof window !== "undefined" && window.sharedFormatTime) ? window.sharedFormatTime : defaultFormatTime;
export function defaultStripAnsi(text) { return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"); }
export var stripAnsi = (typeof window !== "undefined" && window.sharedStripAnsi) ? window.sharedStripAnsi : defaultStripAnsi;
export var scrollState = { _scrollRAF: null, _scrollTargetEl: null };
export var renderState = { _renderTimer: null, _todosAutoHideTimer: null };
export var pendingChatMediaImages = [];
export var hooks = {};

export function md(text) {
  if (!text) return '';
  if (typeof window !== 'undefined' && window && typeof window.renderMarkdown === 'function') return window.renderMarkdown(text);
  if (typeof globalThis !== 'undefined' && typeof globalThis.renderMarkdown === 'function') return globalThis.renderMarkdown(text);
  return esc(text).replace(/\n/g, '<br>');
}

export function mk(tag, cls) {
  var el = document.createElement(tag);
  if (cls) el.className = cls;
  return el;
}

function isNearBottom(el) {
  if (!el) return true;
  var scrollHeight = Number(el.scrollHeight) || 0;
  var clientHeight = Number(el.clientHeight) || 0;
  var scrollTop = Number(el.scrollTop) || 0;
  if (!clientHeight || scrollHeight <= clientHeight) return true;
  return (scrollHeight - scrollTop - clientHeight) <= 60;
}

function updateScrollBottomButton(el) {
  if (!el || !el._scrollBottomBtn) return;
  var shouldShow = Boolean(el._hasMoreNewerWindow || (el._autoScrollPaused && !isNearBottom(el)));
  el._scrollBottomBtn.style.display = shouldShow ? 'flex' : 'none';
}

export function handleMsgListScroll(el) {
  if (!el) return;
  var currentTop = Number(el.scrollTop) || 0;
  var prevTop = Number(el._lastScrollTop) || 0;
  if (isNearBottom(el)) {
    el._autoScrollPaused = false;
  } else if (!el._programmaticScroll && currentTop < prevTop - 2) {
    el._autoScrollPaused = true;
  }
  el._lastScrollTop = currentTop;
  updateScrollBottomButton(el);
}

function clearProgrammaticScrollFlag(el) {
  if (!el) return;
  el._programmaticScroll = false;
  el._lastScrollTop = Number(el.scrollTop) || 0;
  updateScrollBottomButton(el);
}

function performScrollBottom(el) {
  if (!el) return;
  el._programmaticScroll = true;
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
  }
  el.scrollTop = el.scrollHeight;
  el._lastScrollTop = Number(el.scrollTop) || 0;
  el._autoScrollPaused = false;
  updateScrollBottomButton(el);
  function onClearProgrammatic() { clearProgrammaticScrollFlag(el); }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(onClearProgrammatic);
  } else {
    setTimeout(onClearProgrammatic, 0);
  }
}

export function scrollBottom(el, force) {
  if (!el) return;
  if (force) {
    el._autoScrollPaused = false;
  }
  if (el._autoScrollPaused) {
    updateScrollBottomButton(el);
    return;
  }
  if (scrollState._scrollRAF && scrollState._scrollTargetEl === el) {
    cancelAnimationFrame(scrollState._scrollRAF);
    scrollState._scrollRAF = null;
    scrollState._scrollTargetEl = null;
  }
  performScrollBottom(el);
}

function handleScrollRAF(el) {
  scrollState._scrollRAF = null;
  scrollState._scrollTargetEl = null;
  if (!el) return;
  if (el._scrollForce) {
    el._autoScrollPaused = false;
    el._scrollForce = false;
  }
  if (el._autoScrollPaused) {
    updateScrollBottomButton(el);
    return;
  }
  performScrollBottom(el);
}

export function scrollBottomSmooth(el, force) {
  if (!el) return;
  if (force) {
    el._scrollForce = true;
    el._autoScrollPaused = false;
  }
  if (el._autoScrollPaused && !el._scrollForce) {
    updateScrollBottomButton(el);
    return;
  }
  if (scrollState._scrollRAF && scrollState._scrollTargetEl === el) {
    return;
  }
  if (scrollState._scrollRAF) {
    cancelAnimationFrame(scrollState._scrollRAF);
    scrollState._scrollRAF = null;
    scrollState._scrollTargetEl = null;
  }
  scrollState._scrollTargetEl = el;
  function onScrollRAF() { handleScrollRAF(el); }
  if (typeof requestAnimationFrame === 'function') {
    scrollState._scrollRAF = requestAnimationFrame(onScrollRAF);
  } else {
    handleScrollRAF(el);
  }
}

export function closeAllOpenCards(S) {
  if (!S) return;
  if (S.thinkBlock && S.thinkBlock.open && S.thinkBlock.dataset.userOpened !== 'true') {
    S.thinkBlock.open = false;
    var lbl = S.thinkBlock.querySelector('.cr-think-label');
    if (lbl) lbl.textContent = 'Thought process';
  }
  for (var key in S.toolCards) {
    var card = S.toolCards[key];
    if (card && card.open && card.dataset.userOpened !== 'true') {
      card.open = false;
    }
  }
}

function handleContentRenderTimeout(S, msgList) {
  renderState._renderTimer = null;
  if (S.contentDiv && S.contentText !== undefined) {
    S.contentDiv.innerHTML = md(S.contentText);
    S.contentDiv.dataset.rawContent = S.contentText;
    // Scroll AFTER the DOM is updated so scrollHeight is current
    if (msgList) scrollBottomSmooth(msgList);
  }
}

export function scheduleContentRender(S, msgList) {
  if (renderState._renderTimer) return;
  function onRenderTimeout() { handleContentRenderTimeout(S, msgList); }
  renderState._renderTimer = setTimeout(onRenderTimeout, 30);
}

function flushContentRender(S) {
  if (renderState._renderTimer) {
    clearTimeout(renderState._renderTimer);
    renderState._renderTimer = null;
  }
  if (S.contentDiv && S.contentText !== undefined) {
    S.contentDiv.innerHTML = md(S.contentText);
    S.contentDiv.dataset.rawContent = S.contentText;
  }
}

export function closeCurrentContentBlock(S) {
  flushContentRender(S);
  if (S.contentDiv) {
    if (!S.contentText || !S.contentText.trim()) {
      if (S.contentDiv.parentNode) {
        S.contentDiv.parentNode.removeChild(S.contentDiv);
      }
    }
  }
  S.contentDiv = null;
  S.contentText = '';
}

export function clearTodosAutoHideTimer() {
  if (renderState._todosAutoHideTimer) {
    clearTimeout(renderState._todosAutoHideTimer);
    renderState._todosAutoHideTimer = null;
  }
}

export function handleTodosAutoHide(panel) {
  renderState._todosAutoHideTimer = null;
  if (!panel) return;
  panel.style.transition = 'opacity 0.4s ease';
  panel.style.opacity = '0';
  function onFadeOutDone() {
    panel.style.display = 'none';
    panel.style.opacity = '1';
    panel.style.transition = '';
  }
  setTimeout(onFadeOutDone, 400);
}

export function escapeAttrVal(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(String(value == null ? '' : value));
  }
  return String(value == null ? '' : value).replace(/["\\]/g, '\\$&');
}

export function escapeIdSelector(prefix, rawId) {
  var full = prefix + String(rawId == null ? '' : rawId);
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return '#' + CSS.escape(full);
  }
  return '[id="' + escapeAttrVal(full) + '"]';
}

export function isTerminalCardStatus(status) {
  return status === 'success' ||
    status === 'completed' ||
    status === 'error' ||
    status === 'failed' ||
    status === 'stopped' ||
    status === 'cancelled' ||
    status === 'interrupted';
}

export function noop() {}

export function clearStatusLines(S) {
  if (S.statusLines && S.statusLines.length) {
    for (var i = 0; i < S.statusLines.length; i++) {
      var el = S.statusLines[i];
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    S.statusLines = [];
  }
}

export function appendStatusLine(S, body, message) {
  if (!body) return null;
  var d = mk('div', 'cr-status-line');
  d.innerHTML = '<span class="cr-status-bullet">·</span> <span class="cr-status-text">' + esc(message) + '</span>';
  body.appendChild(d);
  if (S.statusLines) S.statusLines.push(d);
  return d;
}

export function padNum(n, width) {
  var s = String(n);
  while (s.length < width) s = ' ' + s;
  return s;
}

function copyToClipboardFallback(text, onSuccess, onError) {
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    var successful = document.execCommand('copy');
    document.body.removeChild(ta);
    if (successful) {
      if (typeof onSuccess === 'function') onSuccess();
    } else {
      if (typeof onError === 'function') onError(new Error('execCommand copy failed'));
    }
  } catch (err) {
    if (typeof onError === 'function') onError(err);
  }
}

function getCopyTextForButton(btn) {
  if (!btn) return '';
  var explicitText = btn.getAttribute('data-copy-text');
  if (explicitText != null && explicitText !== '') {
    return explicitText;
  }

  if (btn.classList.contains('cr-user-copy-btn')) {
    var userBubble = btn.closest ? btn.closest('.cr-user-bubble') : null;
    if (userBubble) {
      var userTextEl = userBubble.querySelector('.cr-user-text');
      if (userTextEl) {
        return userTextEl.textContent || '';
      }
    }
  }

  if (btn.classList.contains('cr-bot-copy-btn')) {
    var botBody = btn.closest ? btn.closest('.cr-bot-body') : null;
    if (botBody) {
      var blocks = botBody.querySelectorAll('.cr-content-block');
      if (blocks && blocks.length > 0) {
        var collected = [];
        for (var bi = 0; bi < blocks.length; bi++) {
          var b = blocks[bi];
          var raw = b.dataset.rawContent || b.innerText || b.textContent || '';
          if (raw && raw.trim()) {
            collected.push(raw.trim());
          }
        }
        if (collected.length > 0) {
          return collected.join('\n\n');
        }
      }
    }
  }

  return '';
}

export function handleCopyButtonClick(evt) {
  if (evt) {
    if (typeof evt.preventDefault === 'function') evt.preventDefault();
    if (typeof evt.stopPropagation === 'function') evt.stopPropagation();
  }
  var copyBtn = (evt && evt.target && evt.target.closest) ? evt.target.closest('.cr-msg-copy-btn') : this;
  if (!copyBtn) return;
  if (copyBtn.classList.contains('cr-copied')) return;

  var textToCopy = getCopyTextForButton(copyBtn);
  if (!textToCopy) return;

  function onCopyDone() {
    copyBtn.classList.add('cr-copied');
    copyBtn.innerHTML = I.check + '<span class="cr-copy-btn-label">Copied!</span>';
    function onRestoreCopyBtn() {
      copyBtn.classList.remove('cr-copied');
      copyBtn.innerHTML = I.copy + '<span class="cr-copy-btn-label">Copy</span>';
    }
    setTimeout(onRestoreCopyBtn, 1800);
  }

  function onCopyFail() {
    copyToClipboardFallback(textToCopy, onCopyDone);
  }

  if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(textToCopy).then(onCopyDone).catch(onCopyFail);
  } else {
    copyToClipboardFallback(textToCopy, onCopyDone);
  }
}

function getKnownModelFamilyLimit(modelName) {
  if (!modelName || typeof modelName !== 'string') return 0;
  var m = modelName.toLowerCase();
  if (m.indexOf('gemini') !== -1) {
    return 1048576;
  }
  if (m.indexOf('gpt-6') !== -1) {
    return 1047576;
  }
  if (m.indexOf('gpt-5') !== -1) {
    return 272000;
  }
  if (m.indexOf('gpt-4.1') !== -1) {
    return 1047576;
  }
  if (m.indexOf('claude-4') !== -1 || m.indexOf('claude-3') !== -1 || m.indexOf('claude-3.5') !== -1 || m.indexOf('claude-3-7') !== -1) {
    return 200000;
  }
  if (m.indexOf('o4-mini') !== -1 || m.indexOf('o1') !== -1 || m.indexOf('o3') !== -1) {
    return 200000;
  }
  if (m.indexOf('gpt-4o') !== -1 || m.indexOf('gpt-4-turbo') !== -1 || m.indexOf('chatgpt-4o') !== -1) {
    return 128000;
  }
  if (m.indexOf('llama-3.1') !== -1 || m.indexOf('llama-3.2') !== -1 || m.indexOf('llama-3.3') !== -1 ||
      m.indexOf('llama3.1') !== -1 || m.indexOf('llama3.2') !== -1 || m.indexOf('llama3.3') !== -1) {
    return 128000;
  }
  if (m.indexOf('deepseek') !== -1) {
    return 128000;
  }
  if (m.indexOf('qwen2.5') !== -1 || m.indexOf('qwen-2.5') !== -1) {
    return 128000;
  }
  if (m.indexOf('mistral-large') !== -1) {
    return 128000;
  }
  if (m.indexOf('mistral') !== -1 || m.indexOf('codestral') !== -1 || m.indexOf('mixtral') !== -1) {
    return 32768;
  }
  if (m.indexOf('phi-3') !== -1 || m.indexOf('phi-4') !== -1) {
    return 128000;
  }
  if (m.indexOf('llama-3') !== -1 || m.indexOf('llama3') !== -1) {
    return 8192;
  }
  if (m.indexOf('gpt-4') !== -1) {
    return 8192;
  }
  if (m.indexOf('gpt-3.5') !== -1) {
    return 16384;
  }
  return 0;
}

export function getModelContextMetadataLimit(modelName) {
  if (!modelName || typeof modelName !== 'string') return 0;
  if (window.CODERUN_DYNAMIC_CONTEXT_LIMITS &&
      typeof window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName] === 'number' &&
      window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName] > 0) {
    return window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName];
  }
  if (typeof window.getModelContextWindow === 'function') {
    var apiCtx = window.getModelContextWindow(modelName);
    if (typeof apiCtx === 'number' && apiCtx > 0) return apiCtx;
  }
  if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
    try {
      var stored = localStorage.getItem('coderun_model_context_windows');
      var cachedMap = stored ? JSON.parse(stored) : null;
      if (cachedMap && typeof cachedMap[ds.modelMetadataKey(modelName)] === 'number' && cachedMap[ds.modelMetadataKey(modelName)] > 0) {
        return cachedMap[ds.modelMetadataKey(modelName)];
      }
    } catch (err) {
      console.debug('[CHATSPACE] Model context metadata unavailable:', err);
    }
  }
  return 0;
}

export function getModelContextLimit(modelName) {
  if (!modelName || typeof modelName !== 'string') return 131072;
  var knownLimit = getKnownModelFamilyLimit(modelName);
  if (window.CODERUN_DYNAMIC_CONTEXT_LIMITS && typeof window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName] === 'number' && window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName] > 0) {
    return window.CODERUN_DYNAMIC_CONTEXT_LIMITS[modelName];
  }

  var cachedCtx = 0;
  if (typeof window.getModelContextWindow === 'function') {
    var apiCtx = window.getModelContextWindow(modelName);
    if (apiCtx && typeof apiCtx === 'number' && apiCtx > 0) cachedCtx = apiCtx;
  }
  if (!cachedCtx && typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
    try {
      var cachedStr = localStorage.getItem('coderun_model_context_windows');
      if (cachedStr) {
        var cachedMap = JSON.parse(cachedStr);
        if (cachedMap && cachedMap[ds.modelMetadataKey(modelName)] && typeof cachedMap[ds.modelMetadataKey(modelName)] === 'number') {
          cachedCtx = cachedMap[ds.modelMetadataKey(modelName)];
        }
      }
    } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
  }

  if (cachedCtx > 0) {
    if (knownLimit >= 200000 && cachedCtx < knownLimit && cachedCtx <= 131072) {
      return knownLimit;
    }
    return cachedCtx;
  }

  return knownLimit || 131072;
}

export function updateUsageDisplay(chatCtx, usage) {
  if (!chatCtx || !chatCtx.container || !usage) return;
  var promptTokens = usage.prompt_tokens || 0;
  var completionTokens = usage.completion_tokens || 0;
  var estimatedPromptTokens = usage.estimated_prompt_tokens || 0;
  var estimatedCompletionTokens = usage.estimated_completion_tokens || 0;
  var totalTokens = (usage.total_tokens || (promptTokens + completionTokens)) + estimatedPromptTokens + estimatedCompletionTokens;
  var inputTokens = promptTokens + estimatedPromptTokens;
  var outputTokens = completionTokens + estimatedCompletionTokens;
  var contextTokens = typeof usage.context_tokens_total === 'number'
    ? usage.context_tokens_total
    : (promptTokens + completionTokens);

  function fmtNum(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return String(n);
  }

  var badgeText = chatCtx.container.querySelector('.cr-usage-text');
  if (badgeText) badgeText.textContent = (usage.usage_estimated || estimatedPromptTokens || estimatedCompletionTokens ? '~' : '') + fmtNum(totalTokens) + ' tokens';

  var valTotal = chatCtx.container.querySelector('.cr-usage-val-total');
  if (valTotal) valTotal.textContent = (usage.usage_estimated || estimatedPromptTokens || estimatedCompletionTokens ? '~' : '') + totalTokens.toLocaleString() + ' tokens';

  var currentModel = chatCtx.model || (chatCtx.conversation && chatCtx.conversation.model) || (window.getDashboardModel ? window.getDashboardModel() : '') || '';
  var maxLimit = (usage.context_limit && Number(usage.context_limit) > 0) ? Number(usage.context_limit) : getModelContextLimit(currentModel);
  var rawPct = 0;
  var pct = 0;
  if (maxLimit > 0 && contextTokens > 0) {
    rawPct = Math.round((contextTokens / maxLimit) * 100);
    pct = Math.min(rawPct, 100);
  }

  var valContext = chatCtx.container.querySelector('.cr-usage-val-context');
  if (valContext) {
    if (contextTokens > 0) {
      valContext.textContent = fmtNum(contextTokens) + ' / ' + fmtNum(maxLimit);
      valContext.title = 'Cumulative provider-reported input and output context across API requests. Repeated history is counted again.';
    } else {
      valContext.textContent = '— / ' + fmtNum(maxLimit);
      valContext.title = 'Cumulative context appears as provider usage is reported for requests in this conversation.';
    }
  }

  var valContextPct = chatCtx.container.querySelector('.cr-context-pct-val');
  if (valContextPct) {
    valContextPct.textContent = contextTokens > 0 ? '(' + rawPct + '%)' : '(—)';
  }

  var fillBar = chatCtx.container.querySelector('.cr-context-bar-fill');
  if (fillBar) {
    var exactContextAvailable = contextTokens > 0;
    fillBar.style.width = (exactContextAvailable ? pct : 0) + '%';
    fillBar.classList.toggle('cr-context-bar-warn', exactContextAvailable && pct >= 70 && pct < 90);
    fillBar.classList.toggle('cr-context-bar-danger', exactContextAvailable && pct >= 90);
  }

  var valInput = chatCtx.container.querySelector('.cr-usage-val-input');
  if (valInput) valInput.textContent = (estimatedPromptTokens ? '~' : '') + inputTokens.toLocaleString();

  var valOutput = chatCtx.container.querySelector('.cr-usage-val-output');
  if (valOutput) valOutput.textContent = (estimatedCompletionTokens ? '~' : '') + outputTokens.toLocaleString();

  var valRequests = chatCtx.container.querySelector('.cr-usage-val-requests');
  if (valRequests) {
    var reqCount = usage.requests || 0;
    if (!reqCount && chatCtx.conversation && chatCtx.conversation.messages) {
      var msgs = chatCtx.conversation.messages;
      for (var mi = 0; mi < msgs.length; mi++) {
        if (msgs[mi] && msgs[mi].role === 'user') {
          reqCount++;
        }
      }
    }
    if (!reqCount && chatCtx.S && chatCtx.S.requestCount) {
      reqCount = chatCtx.S.requestCount;
    }
    valRequests.textContent = String(reqCount || 0);
    if (usage.unreported_calls > 0) {
      valRequests.title = usage.unreported_calls + ' API request(s) had no provider usage report; their token counts are estimated.';
    } else {
      valRequests.title = 'Total API requests in this conversation.';
    }
  }

  var valDuration = chatCtx.container.querySelector('.cr-usage-val-duration');
  if (valDuration) {
    var startTime = (chatCtx.conversation && chatCtx.conversation.createdAt) || chatCtx.startTime;
    if (!startTime) {
      chatCtx.startTime = Date.now();
      startTime = chatCtx.startTime;
    }
    var elapsedMs = Math.max(0, Date.now() - startTime);
    var totalSec = Math.floor(elapsedMs / 1000);
    var hours = Math.floor(totalSec / 3600);
    var minutes = Math.floor((totalSec % 3600) / 60);
    var seconds = totalSec % 60;
    var durStr = '0s';
    if (hours > 0) {
      durStr = hours + 'h ' + minutes + 'm';
    } else if (minutes > 0) {
      durStr = minutes + 'm ' + seconds + 's';
    } else {
      durStr = seconds + 's';
    }
    valDuration.textContent = durStr;
  }
}

export function requestChatMediaData(imgEl, rawSrc) {
  if (!imgEl || !rawSrc) return;
  pendingChatMediaImages.push({ element: imgEl, src: rawSrc });
  var api = window.VSCODE_API || window.vscode;
  if (api && api.postMessage) {
    api.postMessage({
      type: 'getMediaData',
      path: rawSrc
    });
  }
}

export function syncShortcutHints(targetEl) {
  if (typeof window !== 'undefined' && window.CODERUN_SHORTCUTS && typeof window.CODERUN_SHORTCUTS.applyShortcutHints === 'function') {
    window.CODERUN_SHORTCUTS.applyShortcutHints(targetEl || document);
  }
}
