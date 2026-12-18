import * as pu from './pendingMutations.js';
// sidebarThreads.js
// Renders conversation threads, inline renaming, empty welcome screen, and thread CRUD actions.
// Pure functions, traditional function declarations only.

import * as cs from './conversationStore.js';
import * as ds from './dashboardState.js';
import * as sr from './sidebarResizer.js';
import * as sv from '../subagents/dashboardSubagentsView.js';
import * as sh from '../subagents/subagentSessionHelpers.js';
import * as tz from '../traces/subagentTracesView.js';
import * as tv from '../traces/tracesView.js';

// ==========================================
// SIDEBAR THREAD LIST, WELCOME & CONVERSATION ACTIONS
// ==========================================

function applySidebarOpenState(isOpen) {
  ds.state.sidebarOpen = Boolean(isOpen);
  cs.saveStateToVscode();
  var sidebar = document.getElementById("cr-chat-sidebar");
  if (sidebar) {
    sidebar.classList.toggle("open", ds.state.sidebarOpen);
    sidebar.classList.toggle("closed", !ds.state.sidebarOpen);
  }
}

export function isSidebarOverlayingChat(sidebarEl, chatMainEl) {
  if (!sidebarEl) return false;
  if (sidebarEl.classList && sidebarEl.classList.contains("closed")) return false;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      var computed = window.getComputedStyle(sidebarEl);
      if (computed && computed.position) {
        return computed.position === "absolute" || computed.position === "fixed";
      }
    } catch (styleErr) {
      console.debug("[SIDEBAR] Computed style check skipped:", styleErr ? styleErr.message : styleErr);
    }
  }
  if (chatMainEl && typeof sidebarEl.getBoundingClientRect === "function" && typeof chatMainEl.getBoundingClientRect === "function") {
    var sRect = sidebarEl.getBoundingClientRect();
    var mRect = chatMainEl.getBoundingClientRect();
    if (sRect.width > 0 && mRect.width > 0) {
      return sRect.right > mRect.left + 16;
    }
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number") {
    return window.innerWidth <= sr.NARROW_OVERLAY_MAX_WIDTH;
  }
  return false;
}

export function handleChatMainOverlayDismiss(event) {
  if (!event || !ds.state.sidebarOpen) return;
  if (sr.isSidebarResizeActiveOrRecent()) return;
  var sidebarEl = document.getElementById("cr-chat-sidebar");
  var chatMainEl = document.querySelector(".cr-chat-main");
  if (!sidebarEl || !chatMainEl || !isSidebarOverlayingChat(sidebarEl, chatMainEl)) return;

  var target = event.target;
  if (target && typeof target.closest === "function") {
    if (target.closest("#cr-chat-sidebar, #cr-sidebar-resizer, #rail-toggle")) return;
    if (!target.closest(".cr-chat-main")) return;
  }
  applySidebarOpenState(false);
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopPropagation === "function") event.stopPropagation();
}

export function toggleSidebar() {
  var chatPanel = document.getElementById("panel-chat");
  var wasOnChat = chatPanel ? chatPanel.classList.contains("active") : true;
  if (!wasOnChat) {
    ds.hooks.switchPanel("panel-chat", document.getElementById("rail-chat"));
    applySidebarOpenState(true);
  } else {
    applySidebarOpenState(!ds.state.sidebarOpen);
  }
}

function handleThreadItemClick(event) {
  var button = event.target.closest("[data-action]");
  if (button) {
    if (button.dataset.action === "rename") startRename(button.dataset.id);
    if (button.dataset.action === "delete") deleteConversation(button.dataset.id);
    return;
  }
  if (ds.state.renamingId !== this.dataset.id) selectConversation(this.dataset.id);
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return "";
  var date = new Date(timestamp);
  if (isNaN(date.getTime())) return "";
  var now = new Date();
  var diffMs = now.getTime() - date.getTime();
  var diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    var hours = date.getHours();
    var minutes = date.getMinutes();
    var ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12;
    var strMinutes = minutes < 10 ? "0" + minutes : minutes;
    return hours + ":" + strMinutes + " " + ampm;
  } else if (diffDays === 1) {
    return "Yesterday";
  } else if (diffDays < 7) {
    var days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return days[date.getDay()];
  } else {
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return months[date.getMonth()] + " " + date.getDate();
  }
}

function getConversationPreview(conversation) {
  if (!conversation) return "";
  if (conversation.isSummaryOnly === true && (!conversation.messages || conversation.messages.length === 0)) {
    return conversation.preview || "No messages yet";
  }
  if (conversation.messages && conversation.messages.length) {
    var lastUserMsg = null;
    var lastMsg = conversation.messages[conversation.messages.length - 1];
    for (var i = conversation.messages.length - 1; i >= 0; i--) {
      if (conversation.messages[i].role === "user" && conversation.messages[i].content) {
        lastUserMsg = conversation.messages[i];
        break;
      }
    }
    var targetMsg = lastUserMsg || lastMsg;
    if (targetMsg && targetMsg.content) {
      var clean = targetMsg.content.replace(/\s+/g, " ").trim();
      return clean.length > 55 ? clean.slice(0, 52) + "..." : clean;
    }
  }
  return "No messages yet";
}

var _adjacentPrefetchTimer = null;

function scheduleAdjacentSummaryPrefetch() {
  if (!ds.state.isVsCode || !window.VSCODE_API || _adjacentPrefetchTimer) return;
  function runAdjacentSummaryPrefetch() {
    _adjacentPrefetchTimer = null;
    if (!ds.state.isVsCode || !window.VSCODE_API || !Array.isArray(ds.state.conversations)) return;
    ds.state.loadingConversationIds = ds.state.loadingConversationIds || {};
    var hydratedCount = 0;
    for (var hi = 0; hi < ds.state.conversations.length; hi++) {
      var hConv = ds.state.conversations[hi];
      if (hConv && hConv.id && hConv.id !== ds.state.activeConversationId && hConv.isSummaryOnly !== true) {
        hydratedCount += 1;
      }
    }
    if (hydratedCount >= 2) return;
    for (var i = 0; i < ds.state.conversations.length; i++) {
      var candidate = ds.state.conversations[i];
      if (!candidate || !candidate.id || candidate.id === ds.state.activeConversationId) continue;
      if (Number(candidate.messageCount || 0) > 40) continue;
      if (candidate.isSummaryOnly === true && !ds.state.loadingConversationIds[candidate.id]) {
        ds.state.loadingConversationIds[candidate.id] = true;
        window.VSCODE_API.postMessage({ type: "requestSingleConversation", conversationId: candidate.id });
        break;
      }
    }
  }
  _adjacentPrefetchTimer = setTimeout(runAdjacentSummaryPrefetch, 180);
}

function renderLoadingConversationPlaceholder(container, conversation) {
  if (!container) return;
  var title = (conversation && conversation.title) ? ds.esc(conversation.title) : "Loading conversation";
  container.innerHTML =
    '<div class="cr-empty cr-loading-chat" style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:8px;opacity:0.8;">' +
      '<div style="font-weight:600;">' + title + '</div>' +
      '<div style="font-size:12px;">Loading chat history and tool cards...</div>' +
    '</div>';
}

function getConversationTime(conversation) {
  if (!conversation) return "";
  var latestMs = cs.getConversationLastActivityMs(conversation);
  if (latestMs > 0) {
    return formatRelativeTime(latestMs);
  }
  return "";
}

export function renderSidebar() {
  var list = document.getElementById("thread-list");
  if (!list) return;
  list.innerHTML = "";

  if (!ds.state.conversations.length) {
    list.innerHTML = '<div class="cr-empty">No chats yet</div>';
    return;
  }

  cs.sortConversationsByRecentActivity(ds.state.conversations);

  for (var i = 0; i < ds.state.conversations.length; i++) {
    var conversation = ds.state.conversations[i];
    var item = document.createElement("div");
    item.className = "cr-thread-item" + (ds.state.activeConversationId === conversation.id ? " active" : "");
    item.dataset.id = conversation.id;

    if (ds.state.renamingId === conversation.id) {
      var input = document.createElement("input");
      input.className = "cr-rename-input";
      input.id = "rename-input-" + conversation.id;
      input.value = ds.state.renameValue;
      item.appendChild(input);
    } else {
      var preview = getConversationPreview(conversation);
      var timeStr = getConversationTime(conversation);
      var subList = sh.getSubagentsForCurrentSession(conversation.id);
      var mappedSubCount = (ds.state.subagentCountsBySession && ds.state.subagentCountsBySession[conversation.id]) || 0;
      var effectiveSubCount = Math.max(subList ? subList.length : 0, mappedSubCount);
      var subCountBadge = (effectiveSubCount > 0)
        ? '<span class="cr-thread-subagent-badge" title="' + effectiveSubCount + ' subagent(s)">👥 ' + effectiveSubCount + '</span>'
        : '';
      item.innerHTML =
        '<span class="cr-thread-icon">💬</span>' +
        '<div class="cr-thread-content">' +
          '<div class="cr-thread-top-row">' +
            '<span class="cr-thread-title">' + ds.esc(conversation.title || "New chat") + '</span>' +
            subCountBadge +
            (timeStr ? '<span class="cr-thread-time">' + ds.esc(timeStr) + '</span>' : '') +
          '</div>' +
          '<span class="cr-thread-preview">' + ds.esc(preview) + '</span>' +
        '</div>' +
        '<span class="cr-thread-actions">' +
          '<button class="cr-thread-dots" title="Rename" data-action="rename" data-id="' + ds.esc(conversation.id) + '">✎</button>' +
          '<button class="cr-thread-delete" title="Delete" data-action="delete" data-id="' + ds.esc(conversation.id) + '">×</button>' +
        '</span>';
    }

    list.appendChild(item);
  }

  var items = list.querySelectorAll(".cr-thread-item");
  for (var j = 0; j < items.length; j++) {
    items[j].onclick = handleThreadItemClick;
  }

  if (ds.state.renamingId) bindRenameInput();
}

function handleRenameInputBlur() {
  saveRename(ds.state.renamingId);
}

function handleRenameInputKeyDown(event) {
  if (event.key === "Enter") saveRename(ds.state.renamingId);
  if (event.key === "Escape") {
    ds.state.renamingId = null;
    renderSidebar();
  }
}

function bindRenameInput() {
  var input = document.getElementById("rename-input-" + ds.state.renamingId);
  if (!input) return;
  input.focus();
  input.select();
  input.onblur = handleRenameInputBlur;
  input.onkeydown = handleRenameInputKeyDown;
}

function handleChatStreamStart() {
}

function handleChatStreamEnd() {
}

function handleChatStreamError() {
}

function createNewChatWithPrompt(initialPrompt) {
  var nowTs = Date.now();
  var conversation = {
    id: ds.sharedGenId(),
    title: "New chat",
    messages: [],
    createdAt: nowTs,
    updatedAt: nowTs
  };
  ds.state.conversations.unshift(conversation);
  cs.sortConversationsByRecentActivity(ds.state.conversations);
  cs.saveConversations(conversation.id);
  selectConversation(conversation.id);
  if (initialPrompt) {
    function onSetPromptTimeout() {
      var input = document.querySelector(".cr-input");
      if (input) {
        input.value = initialPrompt;
        var count = document.querySelector(".cr-char-count");
        if (count) count.textContent = initialPrompt.length;
        input.focus();
        if (typeof input.setSelectionRange === "function") {
          var len = input.value.length;
          input.setSelectionRange(len, len);
        }
      }
    }
    setTimeout(onSetPromptTimeout, 60);
  }
}

function handleDashboardAvatarError(img) {
  if (!img) return;
  if (window.CODERUN_LOGO_URI && img.src !== window.CODERUN_LOGO_URI) {
    img.src = window.CODERUN_LOGO_URI;
    return;
  }
  var wrapper = img.parentNode;
  if (wrapper) {
    img.style.display = "none";
    var existingSvg = wrapper.querySelector(".cr-welcome-avatar-svg");
    if (!existingSvg) {
      var svgWrap = document.createElement("div");
      svgWrap.className = "cr-welcome-avatar-svg";
      svgWrap.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7H4a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM7 14v2a1 1 0 1 0 2 0v-2H7zm8 0v2a1 1 0 1 0 2 0v-2h-2zM5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1H5v1z"/></svg>';
      wrapper.appendChild(svgWrap);
    }
  }
}

function renderDashboardWelcome(container) {
  if (!container) return;
  var botAvatarSrc = (window.CODERUN_LOGO_URI || window.CODERUN_BOT_AVATAR || "bot-avatar.jpg");
  container.innerHTML =
    '<div class="cr-welcome-screen">' +
      '<div class="cr-welcome-container">' +
        '<div class="cr-welcome-hero">' +
          '<div class="cr-welcome-avatar-wrapper">' +
            '<div class="cr-welcome-avatar-glow"></div>' +
            '<img class="cr-welcome-avatar-img" src="' + botAvatarSrc + '" alt="CodeRun Logo"/>' +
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
      '</div>' +
    '</div>';

  var avatarImg = container.querySelector(".cr-welcome-avatar-img");
  if (avatarImg) {
    function onAvatarError() {
      handleDashboardAvatarError(avatarImg);
    }
    avatarImg.addEventListener("error", onAvatarError);
  }

  function onWelcomeCardClick(e) {
    var btn = e.target.closest("button[data-prompt]");
    if (!btn) return;
    var prompt = btn.getAttribute("data-prompt");
    createNewChatWithPrompt(prompt || "");
  }
  var welcomeScreen = container.querySelector(".cr-welcome-screen");
  if (welcomeScreen) {
    welcomeScreen.addEventListener("click", onWelcomeCardClick);
  }
  container.scrollTop = 0;
}

export function selectConversation(id, opts) {
  ds.state.activeConversationId = id || null;
  ds.state.activeTraceRunIndex = null;
  ds.state.renamingId = null;
  cs.enforceInactiveConversationCacheCap(id || null);
  cs.saveStateToVscode();
  if (!opts || !opts.skipSidebarRender) {
    renderSidebar();
  }

  var container = document.getElementById("chat-area-container");
  if (!container) return;

  if (!id) {
    renderDashboardWelcome(container);
    return;
  }

  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === id) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  if (conversation && conversation.isSummaryOnly === true) {
    renderLoadingConversationPlaceholder(container, conversation);
    if (ds.state.isVsCode && window.VSCODE_API) {
      ds.state.loadingConversationIds = ds.state.loadingConversationIds || {};
      if (!ds.state.loadingConversationIds[id]) {
        ds.state.loadingConversationIds[id] = true;
        window.VSCODE_API.postMessage({ type: "requestSingleConversation", conversationId: id });
      }
    }
    cs.prefetchSubagentsAndTraces(id);
    return;
  }
  if (conversation && typeof window.renderChatSpace === "function") {
    window.renderChatSpace(container, conversation, {
      model: ds.state.selectedModel,
      workspaceFolder: ds.state.workspaceFolder,
      baseUrl: ds.state.baseUrl,
      onStreamStart: handleChatStreamStart,
      onStreamEnd: handleChatStreamEnd,
      onStreamError: handleChatStreamError
    });
    scheduleAdjacentSummaryPrefetch();
  }

  var tracesArea = document.getElementById("traces-area-container");
  if (tracesArea && tracesArea.style.display !== "none") {
    tv.renderTracesView(tracesArea);
  }

  var subagentsArea = document.getElementById("subagents-area-container");
  if (subagentsArea && subagentsArea.style.display !== "none") {
    sv.renderSubagentsView(subagentsArea);
  }

  var subagentTracesArea = document.getElementById("subagent-traces-area-container");
  if (subagentTracesArea && subagentTracesArea.style.display !== "none") {
    tz.renderSubagentTracesView(subagentTracesArea);
  }

  cs.prefetchSubagentsAndTraces(id);
}

function focusComposerTextareaLater() {
  var ta = document.querySelector('.cr-textarea');
  if (ta && !ta.disabled) {
    ta.focus();
  }
}

export function createNewChat() {
  var chatPanel = document.getElementById("panel-chat");
  if (chatPanel && !chatPanel.classList.contains("active")) {
    ds.hooks.switchPanel("panel-chat", document.getElementById("rail-chat"));
  }
  if (typeof window.switchDashboardSubView === "function") {
    window.switchDashboardSubView("chats");
  }
  var nowTs = Date.now();
  var conversation = {
    id: ds.sharedGenId(),
    title: "New chat",
    messages: [],
    createdAt: nowTs,
    updatedAt: nowTs
  };
  ds.state.conversations.unshift(conversation);
  cs.sortConversationsByRecentActivity(ds.state.conversations);
  cs.saveConversations(conversation.id);
  selectConversation(conversation.id);
  setTimeout(focusComposerTextareaLater, 20);
}

function startRename(id) {
  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === id) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  ds.state.renamingId = id;
  ds.state.renameValue = conversation ? conversation.title || "" : "";
  renderSidebar();
}

function saveRename(id) {
  var input = document.getElementById("rename-input-" + id);
  var title = input ? input.value.trim() : "";
  var conversation = null;
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id === id) {
      conversation = ds.state.conversations[i];
      break;
    }
  }
  if (conversation && title) {
    conversation.title = title;
    if (ds.state.isVsCode && window.VSCODE_API && conversation.isSummaryOnly === true) {
      window.VSCODE_API.postMessage({ type: "renameConversation", id: id, title: title });
    } else {
      cs.saveConversations(id);
    }
  }
  ds.state.renamingId = null;
  renderSidebar();
}

function deleteConversation(id) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "confirmDelete",
      id: id
    });
    return;
  }
  if (confirm("Delete this conversation?")) performDelete(id);
}

export function performDelete(id) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "deleteConversation", id: id });
    return;
  }
  finishDelete(id);
}

function finishDelete(id) {
  pu.pending.delete(id);
  pu.failed.delete(id);
  if (window._chatCtxRegistry) delete window._chatCtxRegistry[id];
  var deletingActiveConversation = ds.state.activeConversationId === id;
  var remaining = [];
  for (var i = 0; i < ds.state.conversations.length; i++) {
    if (ds.state.conversations[i].id !== id) {
      remaining.push(ds.state.conversations[i]);
    }
  }
  ds.state.conversations = remaining;
  if (deletingActiveConversation) {
    if (!Object.keys(window._chatCtxRegistry || {}).length) window.activeChatStreamCallback = null;
    ds.state.activeConversationId = ds.state.conversations[0] ? ds.state.conversations[0].id : null;
  }
  if (!ds.state.isVsCode) cs.saveConversations();
  renderSidebar();
  if (deletingActiveConversation) {
    selectConversation(ds.state.activeConversationId, { skipSidebarRender: true });
  }
}

export function performClearAll() {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "stopChat" });
    window.VSCODE_API.postMessage({ type: "clearAllConversations" });
    return;
  }
  finishClearAll();
}

export function handleRemovalResult(message) {
  if (!message.ok) {
    window.webviewAlert?.(message.error || 'Conversation removal failed');
    return;
  }
  if (message.id) finishDelete(message.id);
  else finishClearAll();
}

function finishClearAll() {
  pu.pending.clear();
  pu.failed.clear();
  window._chatCtxRegistry = {};
  if (window.activeChatStreamCallback) window.activeChatStreamCallback = null;
  ds.state.conversations = [];
  ds.state.activeConversationId = null;
  if (!ds.state.isVsCode) cs.saveConversations();
  renderSidebar();
  selectConversation(null, { skipSidebarRender: true });
}
