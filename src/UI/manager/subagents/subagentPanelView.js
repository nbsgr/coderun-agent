// subagentPanelView.js
// Renders the Subagents panel, binds lifecycle actions, and routes live subagent events.
// Pure functions, traditional function declarations only.

import * as ss from './subagentStorage.js';
import * as sc from './subagentCards.js';

// ==========================================
// SUBAGENT PANEL VIEW & LIVE EVENT HANDLERS
// ==========================================

function compareSubagentsByStartedAt(a, b) {
  var ta = a.startedAt || 0;
  var tb = b.startedAt || 0;
  return ta - tb;
}

export function renderSubagentsView(container, targetSubagentId, customSessionId, viewOptions) {
  if (!container) return;

  var activeSessionId = customSessionId || null;
  if (!activeSessionId && typeof window !== 'undefined' && window.VSCODE_API) {
    try {
      var vsState = window.VSCODE_API.getState() || {};
      if (vsState.activeConversationId) {
        activeSessionId = vsState.activeConversationId;
      }
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }
  if (!activeSessionId && typeof window !== 'undefined' && window.ACTIVE_CONVERSATION_ID) {
    activeSessionId = window.ACTIVE_CONVERSATION_ID;
  }
  if (!activeSessionId && typeof localStorage !== 'undefined') {
    try {
      var storedConv = localStorage.getItem('coderun_conversations');
      if (storedConv) {
        var convs = JSON.parse(storedConv);
        if (convs && convs.length) activeSessionId = convs[0].id;
      }
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }

  var activeId = activeSessionId || 'default';
  var subagents = ss.getSubagentListForSession(activeSessionId);

  if (!subagents || subagents.length === 0) {
    var isLoadingSub = Boolean(viewOptions && viewOptions.isLoading);
    var emptyTitleText = isLoadingSub ? 'Loading subagents...' : 'No subagents are created in this chat';
    var botAvatarSrc = (typeof window !== 'undefined' && window.CODERUN_BOT_AVATAR) ? window.CODERUN_BOT_AVATAR : 'bot-avatar.jpg';
    var botAvatarHtml = '<img class="cr-bot-avatar-img cr-subagent-empty-avatar" src="' + ss.escHtml(botAvatarSrc) + '" alt="Bot" onerror="this.outerHTML=\'<svg class=\\\'cr-icon\\\' viewBox=\\\'0 0 24 24\\\' fill=\\\'currentColor\\\' style=\\\'width:36px;height:36px;color:#58a6ff;\\\'><path d=\\\'M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7H4a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM7 14v2a1 1 0 1 0 2 0v-2H7zm8 0v2a1 1 0 1 0 2 0v-2h-2zM5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1H5v1z\\\'/></svg>\'"/>';
    container.innerHTML = (
      '<div class="cr-subagents-panel">' +
        '<div class="cr-subagents-toolbar">' +
          '<div class="cr-subagents-toolbar-left">' +
            '<span class="cr-subagents-title">Subagents</span>' +
            '<span class="cr-subagents-count-badge">0</span>' +
          '</div>' +
        '</div>' +
        '<div class="cr-subagents-empty">' +
          '<div class="cr-subagents-empty-icon">' +
            '<div class="cr-subagent-empty-avatar-wrap">' +
              botAvatarHtml +
            '</div>' +
          '</div>' +
          '<div class="cr-subagents-empty-title" data-empty="No subagents created">' + ss.escHtml(emptyTitleText) + '</div>' +
        '</div>' +
      '</div>'
    );
    return;
  }

  subagents.sort(compareSubagentsByStartedAt);

  var existingOpen = container.querySelector ? container.querySelector('.cr-subagent-card[open]') : null;
  var openId = targetSubagentId || (existingOpen ? (existingOpen.getAttribute('data-subagent-id') || existingOpen.getAttribute('data-agent-id')) : null);

  var cardsHtml = '';
  for (var c = 0; c < subagents.length; c++) {
    var sub = subagents[c];
    var isSubOpen = Boolean(openId && (sub.sessionId === openId || sub.agentId === openId || sub.id === openId));
    cardsHtml += sc.buildSubagentDropdownCardHtml(sub, isSubOpen);
  }

  var html = (
    '<div class="cr-subagents-panel">' +
      '<div class="cr-subagents-toolbar">' +
        '<div class="cr-subagents-toolbar-left">' +
          '<span class="cr-subagents-title">Subagents</span>' +
          '<span class="cr-subagents-count-badge">' + subagents.length + '</span>' +
        '</div>' +
        '<div class="cr-subagents-toolbar-right">' +
          '<span class="cr-subagents-toolbar-desc">Click on any subagent to view complete execution details</span>' +
        '</div>' +
      '</div>' +
      '<div class="cr-subagents-list" id="crSubagentsList">' +
        cardsHtml +
      '</div>' +
    '</div>'
  );

  container.innerHTML = html;

  // Bind click handlers for action buttons (Resume, Stop, Pause)
  if (typeof container.querySelectorAll === 'function') {
    var resumeBtns = container.querySelectorAll('.cr-subagent-resume-btn');
    for (var r = 0; r < resumeBtns.length; r++) {
      resumeBtns[r].onclick = handleResumeClick;
    }

    var pauseBtns = container.querySelectorAll('.cr-subagent-pause-btn');
    for (var p = 0; p < pauseBtns.length; p++) {
      pauseBtns[p].onclick = handlePauseClick;
    }

    var stopBtns = container.querySelectorAll('.cr-subagent-stop-btn');
    for (var st = 0; st < stopBtns.length; st++) {
      stopBtns[st].onclick = handleStopClick;
    }

    // Bind click handler for "View Subagent Traces ↗" links
    var traceLinks = container.querySelectorAll('.cr-subagent-view-trace-link');
    for (var t = 0; t < traceLinks.length; t++) {
      traceLinks[t].onclick = handleViewTraceClick;
    }

    var diffAcceptBtns = container.querySelectorAll('.cr-diff-accept');
    for (var da = 0; da < diffAcceptBtns.length; da++) {
      function onSubPanelDiffAcceptClick(ev) {
        var btn = ev.currentTarget;
        var dId = btn.getAttribute('data-diff-id');
        if (dId && typeof window !== 'undefined' && window.VSCODE_API) {
          window.VSCODE_API.postMessage({ type: 'acceptDiff', diffId: dId, sessionId: activeId });
        }
        if (typeof ss.updateSubagentDiffStatus === 'function') {
          ss.updateSubagentDiffStatus(activeId, dId, 'approved');
        } else if (typeof window !== 'undefined' && typeof window.updateSubagentDiffStatus === 'function') {
          window.ss.updateSubagentDiffStatus(activeId, dId, 'approved');
        }
        var c = btn.closest('.cr-diff-card');
        if (c && typeof window !== 'undefined' && typeof window.setDiffCardStatus === 'function') {
          window.setDiffCardStatus(c, 'approved');
        }
        try {
          var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + ss.escapeAttrVal(dId) + '"]');
          for (var ac = 0; ac < allCards.length; ac++) {
            if (typeof window.setDiffCardStatus === 'function') {
              window.setDiffCardStatus(allCards[ac], 'approved');
            }
          }
          if (typeof window !== 'undefined' && typeof window.refreshActiveAgentControls === 'function') {
            window.refreshActiveAgentControls();
          }
        } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      }
      diffAcceptBtns[da].onclick = onSubPanelDiffAcceptClick;
    }

    var diffRejectBtns = container.querySelectorAll('.cr-diff-reject');
    for (var dr = 0; dr < diffRejectBtns.length; dr++) {
      function onSubPanelDiffRejectClick(ev) {
        var btn = ev.currentTarget;
        var dId = btn.getAttribute('data-diff-id');
        if (dId && typeof window !== 'undefined' && window.VSCODE_API) {
          window.VSCODE_API.postMessage({ type: 'rejectDiff', diffId: dId, sessionId: activeId });
        }
        if (typeof ss.updateSubagentDiffStatus === 'function') {
          ss.updateSubagentDiffStatus(activeId, dId, 'rejected');
        } else if (typeof window !== 'undefined' && typeof window.updateSubagentDiffStatus === 'function') {
          window.ss.updateSubagentDiffStatus(activeId, dId, 'rejected');
        }
        var c = btn.closest('.cr-diff-card');
        if (c && typeof window !== 'undefined' && typeof window.setDiffCardStatus === 'function') {
          window.setDiffCardStatus(c, 'rejected');
        }
        try {
          var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + ss.escapeAttrVal(dId) + '"]');
          for (var ac = 0; ac < allCards.length; ac++) {
            if (typeof window.setDiffCardStatus === 'function') {
              window.setDiffCardStatus(allCards[ac], 'rejected');
            }
          }
          if (typeof window !== 'undefined' && typeof window.refreshActiveAgentControls === 'function') {
            window.refreshActiveAgentControls();
          }
        } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      }
      diffRejectBtns[dr].onclick = onSubPanelDiffRejectClick;
    }

    var diffFullBtns = container.querySelectorAll('.cr-diff-full-btn');
    for (var df = 0; df < diffFullBtns.length; df++) {
      function onSubPanelDiffFullClick(ev) {
        var btn = ev.currentTarget;
        var dId = btn.getAttribute('data-diff-id');
        if (dId && typeof window !== 'undefined' && window.VSCODE_API) {
          window.VSCODE_API.postMessage({ type: 'openDiffEditor', diffId: dId, sessionId: activeId });
        }
      }
      diffFullBtns[df].onclick = onSubPanelDiffFullClick;
    }

    var undoBtns = container.querySelectorAll('.cr-action-undo');
    for (var u = 0; u < undoBtns.length; u++) {
      function onSubPanelUndoClick(ev) {
        var btn = ev.currentTarget;
        var cpId = btn.getAttribute('data-cp-id');
        var fPath = btn.getAttribute('data-file-path');
        btn.disabled = true;
        btn.innerHTML = '↩ Undoing...';
        if (typeof window !== 'undefined' && window.VSCODE_API) {
          window.VSCODE_API.postMessage({
            type: 'undoCheckpoint',
            filePath: fPath,
            checkpointId: cpId,
            sessionId: activeId
          });
        }
      }
      undoBtns[u].onclick = onSubPanelUndoClick;
    }
  }

  if (typeof window !== 'undefined' && window.CODERUN_SHORTCUTS && typeof window.CODERUN_SHORTCUTS.applyShortcutHints === 'function') {
    window.CODERUN_SHORTCUTS.applyShortcutHints(container);
  }
}

function handleResumeClick(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'resumeSubagent', agentId: agentId });
  }
}

function handlePauseClick(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'pauseSubagent', agentId: agentId });
  }
}

function handleStopClick(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'stopSubagent', agentId: agentId, reason: 'Stopped by user from Subagents panel' });
  }
}

function handleViewTraceClick(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  var agentId = this.getAttribute('data-subagent-id');
  if (window.switchDashboardSubView) {
    window.switchDashboardSubView('subagentTraces', agentId);
  }
}

export function handleSubagentEvent(event) {
  if (!event) return;
  var subPayload = event.subagent || {};
  var targetSessionId = event.parentSessionId ||
    event.rootSessionId ||
    (event.data && event.data.parentSessionId) ||
    subPayload.parentSessionId ||
    event.sessionId ||
    (typeof window !== 'undefined' && typeof window.getDashboardActiveConversationId === 'function' ? window.getDashboardActiveConversationId() : '');
  if (!targetSessionId) return;
  var subagents = ss.getSubagentListForSession(targetSessionId);
  var agentId = event.agentId || event.subagent_id || event.subagentId || subPayload.agentId || subPayload.id || (event.data && event.data.agentId);
  if (!agentId) return;

  var effStatus = event.status ||
    subPayload.status ||
    (event.result && event.result.status) ||
    (event.data && event.data.status) ||
    (event.type === 'subagent_completed' ? 'completed' : event.type === 'subagent_failed' ? 'failed' : event.type === 'subagent_paused' ? 'paused' : event.type === 'subagent_stopped' ? 'stopped' : 'running');
  var effName = event.name || event.subagentName || subPayload.name || (event.result && event.result.name) || (event.data && event.data.name) || agentId;
  var effRole = event.role || event.subagentRole || subPayload.role || (event.result && event.result.role) || (event.data && event.data.role) || 'coder';
  var effTask = event.task || subPayload.task || (event.data && event.data.task) || '';

  var found = false;
  var childSession = event.subagentSessionId || event.trace?.sessionId || subPayload.sessionId;
  for (var i = 0; i < subagents.length; i++) {
    if (childSession && subagents[i].sessionId ? subagents[i].sessionId === childSession :
        subagents[i].agentId === agentId || subagents[i].id === agentId) {
      if (childSession) subagents[i].sessionId = childSession;
      found = true;
      if (effStatus) subagents[i].status = effStatus;
      if (effName) subagents[i].name = effName;
      if (effRole) subagents[i].role = effRole;
      if (effTask) subagents[i].task = effTask;
      if (event.result) subagents[i].result = event.result;
      if (event.trace) subagents[i].trace = event.trace;
      if (event.data) {
        for (var k in event.data) {
          subagents[i][k] = event.data[k];
        }
      }
      break;
    }
  }

  if (!found) {
    subagents.push({
      agentId: agentId,
      id: event.id || subPayload.id || agentId,
      name: effName,
      role: effRole,
      status: effStatus,
      task: effTask,
      sessionId: childSession || '',
      result: event.result || null,
      trace: event.trace || null,
      startedAt: Date.now()
    });
  }

  ss.saveSubagentListForSession(targetSessionId, subagents);

  var subContainer = document.getElementById('subagents-area-container');
  if (subContainer && subContainer.style.display !== 'none') {
    renderSubagentsView(subContainer, null, targetSessionId);
  }
}

// Attach helpers to window for global access
if (typeof window !== 'undefined') {
  window.renderSubagentsView = renderSubagentsView;
  window.handleSubagentEvent = handleSubagentEvent;
}
