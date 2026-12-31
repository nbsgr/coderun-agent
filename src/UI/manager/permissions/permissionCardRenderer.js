// permissionCardRenderer.js
// Renders 4-action permission cards, global pending controls bar, and batch diff/permission actions.
// Pure functions, traditional function declarations only.

import * as groups from '../tools/toolGroups.js';
import * as cx from '../chats/chatContextState.js';
import * as df from '../diffs/diffCardRenderer.js';
import * as tr from '../tools/terminalCardRenderer.js';
import * as tx from '../tools/toolCardRenderer.js';
import * as up from './unifiedPermissionCardRenderer.js';

// ==========================================
// PERMISSION REQUEST & GLOBAL CONTROLS RENDERER
// ==========================================

function markResolved(actions) {
  var card = actions.closest?.('.cr-permission-section, .cr-permission-card');
  var heading = card?.querySelector?.('.cr-permission-prompt-title, .cr-permission-title');
  if (heading) heading.textContent = 'Permission decision';
}

export function settlePendingPermissionById(chatCtx, id, statusLabel, owner) {
  if (!chatCtx || !id) return;
  if (chatCtx.permissionQueue && chatCtx.permissionQueue.length) {
    for (var pending of chatCtx.permissionQueue) {
      if (pending.toolCallId === id && pending.ownerSessionId === owner) {
        if (pending.requestId) return;
        id = pending.id;
        break;
      }
    }
    var nextQueue = [];
    for (var qi = 0; qi < chatCtx.permissionQueue.length; qi++) {
      if (chatCtx.permissionQueue[qi].id !== id) {
        nextQueue.push(chatCtx.permissionQueue[qi]);
      }
    }
    chatCtx.permissionQueue = nextQueue;
  }
  var actionsEl = chatCtx.msgList ? chatCtx.msgList.querySelector(cx.escapeIdSelector('actions-', id)) : null;
  if (actionsEl?._approvalEntry) groups.approval(actionsEl._approvalEntry, false);
  if (actionsEl && actionsEl.querySelector('button[data-action]')) {
    markResolved(actionsEl);
    actionsEl.innerHTML = '<span class="cr-permission-status ' + (statusLabel?.startsWith('✓') ? 'allowed' : 'denied') + '">' + cx.esc(statusLabel || '✗ Denied') + '</span>';
  }
  updateAgentControlsPanel(chatCtx);
}

export function clearAllPendingControls(chatCtx, statusLabel) {
  if (!chatCtx) return;
  if (chatCtx.permissionQueue && chatCtx.permissionQueue.length) {
    var queueCopy = chatCtx.permissionQueue.slice();
    chatCtx.permissionQueue = [];
    for (var qi = 0; qi < queueCopy.length; qi++) {
      var qItem = queueCopy[qi];
      if (qItem && qItem.id && chatCtx.msgList) {
        var actionsEl = chatCtx.msgList.querySelector(cx.escapeIdSelector('actions-', qItem.id));
        if (actionsEl && actionsEl.querySelector('button[data-action]')) {
          markResolved(actionsEl);
          actionsEl.innerHTML = '<span class="cr-permission-status denied">' + cx.esc(statusLabel || '✗ Cancelled') + '</span>';
        }
      }
    }
  }
  if (chatCtx.msgList) {
    var leftoverAllowBtns = chatCtx.msgList.querySelectorAll('.cr-permission-actions button[data-action="allow"]');
    for (var lbi = 0; lbi < leftoverAllowBtns.length; lbi++) {
      var actBox = leftoverAllowBtns[lbi].closest('.cr-permission-actions');
      if (actBox) {
        markResolved(actBox);
        actBox.innerHTML = '<span class="cr-permission-status denied">' + cx.esc(statusLabel || '✗ Cancelled') + '</span>';
      }
    }
    var leftoverDiffCards = chatCtx.msgList.querySelectorAll('.cr-diff-card[data-diff-status="pending"]');
    for (var ldi = 0; ldi < leftoverDiffCards.length; ldi++) {
      df.setDiffCardStatus(leftoverDiffCards[ldi], 'rejected');
    }
  }
  updateAgentControlsPanel(chatCtx);
}

export function resolvePermissionItem(chatCtx, id, act, toolFallback) {
  if (!chatCtx) return;
  var item = null;
  var qIndex = -1;
  if (chatCtx.permissionQueue && chatCtx.permissionQueue.length) {
    for (var qi = 0; qi < chatCtx.permissionQueue.length; qi++) {
      if (id && chatCtx.permissionQueue[qi].id === id) {
        item = chatCtx.permissionQueue[qi];
        qIndex = qi;
        break;
      }
    }
  }
  if (!item && !id && chatCtx.permissionQueue && chatCtx.permissionQueue.length) {
    item = chatCtx.permissionQueue[0];
    qIndex = 0;
  }
  var lookupId = (item && item.id) || id;
  var actionsEl = (chatCtx.msgList && lookupId) ? chatCtx.msgList.querySelector(cx.escapeIdSelector('actions-', lookupId)) : null;
  if (id && !item && !actionsEl) {
    return;
  }
  var awaitingHost = Boolean(item?.requestId && window.VSCODE_API);
  if (awaitingHost) {
    if (item.submitted) return;
    item.submitted = act;
  }
  if (!awaitingHost && qIndex !== -1) {
    chatCtx.permissionQueue.splice(qIndex, 1);
  }
  var isAllow = act === 'allow' || act === 'always-allow';
  var isAlways = act === 'always-allow' || act === 'always-deny';
  var label = isAlways
    ? (isAllow ? '✓ Always Allowed' : '✗ Always Denied')
    : (isAllow ? '✓ Allowed' : '✗ Denied');

  if (actionsEl && !awaitingHost) {
    groups.approval(actionsEl._approvalEntry, false);
    markResolved(actionsEl);
    actionsEl.innerHTML = '<span class="cr-permission-status ' + (isAllow ? 'allowed' : 'denied') + '">' + label + '</span>';
  }

  if (window.VSCODE_API && lookupId) {
    var resolvedTool = (item && item.tool) || (actionsEl && actionsEl.dataset.tool) || toolFallback || '';
    var resolvedOwner = (item && item.ownerSessionId) || (chatCtx && chatCtx.convId) || 'default';
    window.VSCODE_API.postMessage({
      type: 'permissionResponse',
      approved: isAllow,
      requestId: item?.requestId,
      toolCallId: item?.toolCallId || lookupId,
      always: isAlways,
      tool: resolvedTool,
      sessionId: resolvedOwner
    });
  }

  updateAgentControlsPanel(chatCtx);
}

export function updateAgentControlsPanel(chatCtx) {
  var controlsPanel = chatCtx.controlsPanel;
  var msgList = chatCtx.msgList;
  if (!controlsPanel) return;

  if (!chatCtx.permissionQueue) chatCtx.permissionQueue = [];

  if (msgList) {
    var domAllowBtns = msgList.querySelectorAll('.cr-permission-actions button[data-action="allow"]');
    for (var dbi = 0; dbi < domAllowBtns.length; dbi++) {
      var dBtnId = domAllowBtns[dbi].getAttribute('data-id');
      if (dBtnId) {
        var foundInQ = false;
        for (var fqi = 0; fqi < chatCtx.permissionQueue.length; fqi++) {
          if (chatCtx.permissionQueue[fqi].id === dBtnId) {
            foundInQ = true;
            break;
          }
        }
        if (!foundInQ) {
          var permParent = domAllowBtns[dbi].closest('.cr-permission-actions, .cr-permission-section, .cr-permission-card, .cr-tool-card');
          var pToolName = (permParent && (permParent.dataset.toolName || permParent.dataset.tool)) || '';
          chatCtx.permissionQueue.push({
            id: dBtnId,
            tool: pToolName,
            ownerSessionId: chatCtx.convId,
            isSubagentTool: false
          });
        }
      }
    }
  }

  var pendingDiffs = msgList ? msgList.querySelectorAll('.cr-diff-card[data-diff-status="pending"] .cr-diff-accept') : [];
  var pendingPermCount = chatCtx.permissionQueue.length;
  var totalPending = pendingPermCount + pendingDiffs.length;

  if (totalPending > 0) {
    controlsPanel.style.display = 'block';
    var shieldSvg = '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
    var html = '<div class="cr-controls-inner">';

    if (pendingPermCount > 0) {
      var activePerm = chatCtx.permissionQueue[0];
      var badgeText = '';
      if (activePerm.isSubagentTool || activePerm.subagentName) {
        var subRole = activePerm.subagentRole ? String(activePerm.subagentRole).toUpperCase() : 'SUBAGENT';
        var subName = activePerm.subagentName || 'Subagent';
        badgeText = '[' + subRole + ': ' + subName + '] ' + tx.formatToolName(activePerm.tool);
      } else {
        badgeText = tx.formatToolName(activePerm.tool);
      }

      var review = activePerm.args;
      var hookReview = activePerm.tool?.endsWith('_hook') && review?.definition && review?.notice;
      var queueText = '';
      if (pendingPermCount > 1) {
        queueText = ' (1 of ' + pendingPermCount + ')';
      }

      html +=
        '<div class="cr-controls-left">' +
          '<span class="cr-controls-shield">' + shieldSvg + '</span>' +
          '<span class="cr-controls-label">' +
            'Confirmation required: <span class="cr-controls-tool-badge">' + cx.esc(badgeText) + '</span>' +
            (queueText ? '<span class="cr-controls-queue-count" style="margin-left:4px;color:#94a3b8;font-size:11px;">' + cx.esc(queueText) + '</span>' : '') +
          '</span>' +
        '</div>' +
        (hookReview ? '<details class="cr-hook-review"><summary>' + cx.esc(review.action) + ' · Review hook</summary><pre>' +
          cx.esc(JSON.stringify(review, null, 2)) + '</pre></details>' : '') +
        '<div class="cr-controls-buttons">' +
          '<button class="cr-btn cr-btn-allow cr-btn-continue-all" data-action="allow" data-id="' + cx.esc(activePerm.id) + '" title="Allow this call">Allow</button>' +
          '<button class="cr-btn cr-btn-deny cr-btn-quit-all" data-action="deny" data-id="' + cx.esc(activePerm.id) + '" title="Deny this call">Deny</button>' +
          '<button class="cr-btn cr-btn-always-allow" data-action="always-allow" data-id="' + cx.esc(activePerm.id) + '" title="Allow this tool with identical arguments in this chat">Always Allow</button>' +
          '<button class="cr-btn cr-btn-always-deny" data-action="always-deny" data-id="' + cx.esc(activePerm.id) + '" title="Always deny this tool">Always Deny</button>' +
        '</div>';
    } else {
      var subDiffBadge = '';
      var firstPendingDiff = msgList ? msgList.querySelector('.cr-diff-card[data-diff-status="pending"]') : null;
      if (firstPendingDiff && firstPendingDiff.dataset.toolDisplayName) {
        subDiffBadge = ' <span class="cr-controls-tool-badge">' + cx.esc(firstPendingDiff.dataset.toolDisplayName) + '</span>';
      }
      html +=
        '<div class="cr-controls-left">' +
          '<span class="cr-controls-shield">' + shieldSvg + '</span>' +
          '<span class="cr-controls-label">Confirmation required:' + subDiffBadge + ' (' + pendingDiffs.length + ' file change' + (pendingDiffs.length > 1 ? 's' : '') + ' pending approval)</span>' +
        '</div>' +
        '<div class="cr-controls-buttons">' +
          '<button class="cr-btn cr-btn-accept-all-diffs" title="Accept all pending file changes">Accept All</button>' +
          '<button class="cr-btn cr-btn-reject-all-diffs" title="Reject all pending file changes">Reject All</button>' +
        '</div>';
    }

    html += '</div>';
    controlsPanel.innerHTML = html;

    var buttons = controlsPanel.querySelectorAll('.cr-controls-buttons button[data-action]');
    for (var bi = 0; bi < buttons.length; bi++) {
      function onControlBtnClick(ev) {
        var targetBtn = ev.currentTarget;
        var act = targetBtn.getAttribute('data-action');
        var targetId = targetBtn.getAttribute('data-id');
        resolvePermissionItem(chatCtx, targetId, act);
      }
      buttons[bi].disabled = Boolean(activePerm?.submitted);
      buttons[bi].onclick = onControlBtnClick;
    }

    var acceptAllDiffsBtn = controlsPanel.querySelector('.cr-btn-accept-all-diffs');
    if (acceptAllDiffsBtn) {
      function onAcceptAllDiffsClick() { handleAcceptAllDiffsClick(chatCtx); }
      acceptAllDiffsBtn.onclick = onAcceptAllDiffsClick;
    }

    var rejectAllDiffsBtn = controlsPanel.querySelector('.cr-btn-reject-all-diffs');
    if (rejectAllDiffsBtn) {
      function onRejectAllDiffsClick() { handleRejectAllDiffsClick(chatCtx); }
      rejectAllDiffsBtn.onclick = onRejectAllDiffsClick;
    }
    cx.syncShortcutHints(controlsPanel);
  } else {
    controlsPanel.style.display = 'none';
    controlsPanel.innerHTML = '';
  }
  if (msgList && !msgList._autoScrollPaused) {
    cx.scrollBottomSmooth(msgList);
  }
}

function handleAcceptAllDiffsClick(chatCtx) {
  var acceptBtns = chatCtx.msgList.querySelectorAll('.cr-diff-card[data-diff-status="pending"] .cr-diff-accept');
  for (var i = 0; i < acceptBtns.length; i++) {
    acceptBtns[i].click();
  }
  updateAgentControlsPanel(chatCtx);
}

function handleRejectAllDiffsClick(chatCtx) {
  var rejectBtns = chatCtx.msgList.querySelectorAll('.cr-diff-card[data-diff-status="pending"] .cr-diff-reject');
  for (var i = 0; i < rejectBtns.length; i++) {
    rejectBtns[i].click();
  }
  updateAgentControlsPanel(chatCtx);
}

export function appendPermissionRequestBlock(chatCtx, body, tool, args, toolCallId, ownerSessionId, requestId) {
  var id = requestId || toolCallId;
  if (!chatCtx) return null;
  var sanitizedArgs = tx.sanitizeToolArgs(args);
  var isSubagentTool = !!(args && (args._subagentName || args._subagentRole || args.agentType === 'subagent')) ||
    (ownerSessionId && ownerSessionId !== chatCtx.convId);

  if (!chatCtx.permissionQueue) chatCtx.permissionQueue = [];
  // Retire only a replaced request from this owner, never a sibling's card.
  for (var previous of chatCtx.permissionQueue.slice()) {
    if (previous.toolCallId === toolCallId && previous.ownerSessionId === ownerSessionId && previous.id !== id) {
      settlePendingPermissionById(chatCtx, previous.id, 'Replaced');
    }
  }
  var alreadyInQueue = false;
  for (var qi = 0; qi < chatCtx.permissionQueue.length; qi++) {
    if (chatCtx.permissionQueue[qi].id === id) {
      alreadyInQueue = true;
      break;
    }
  }
  if (!alreadyInQueue) {
    chatCtx.permissionQueue.push({
      id: id,
      tool: tool,
      args: sanitizedArgs,
      requestId,
      toolCallId,
      ownerSessionId: ownerSessionId || chatCtx.convId,
      isSubagentTool: isSubagentTool,
      subagentName: (args && args._subagentName) || null,
      subagentRole: (args && args._subagentRole) || null
    });
  }

  var effectiveBody = body || (chatCtx.S && chatCtx.S.botBody) || chatCtx.msgList;
  updateAgentControlsPanel(chatCtx);

  // UNIVERSAL RULE: If tool call is from ANY subagent, NEVER render in main chat!
  if (isSubagentTool) {
    return null;
  }

  if (!effectiveBody) return null;
  var subtitle = tx.getToolSubtitle(tool, sanitizedArgs);

  var pendingCard = tx.findPendingCardByToolName(chatCtx.S, tool, toolCallId);

  if (!pendingCard) {
    var cardKey = tool + '_' + (++chatCtx.S._toolIdCounter) + '_' + Date.now();
    if (tool === 'run_terminal') {
      pendingCard = tr.appendTerminalCard(chatCtx.S, chatCtx.msgList, effectiveBody, cardKey, tool, sanitizedArgs, 'pending', null);
      pendingCard.dataset.toolCallId = toolCallId;
      pendingCard.dataset.permissionId = id;
      pendingCard.dataset.terminalId = '';
      chatCtx.S.toolCards[cardKey] = pendingCard;
      chatCtx.S.toolCards[toolCallId] = pendingCard;
      chatCtx.S._toolQueue.push({ key: cardKey, toolName: tool, id: toolCallId });
    } else {
      pendingCard = tx.appendToolCard(chatCtx.S, chatCtx.msgList, effectiveBody, cardKey, tool, sanitizedArgs, 'running', null);
      pendingCard.dataset.toolCallId = toolCallId;
      pendingCard.dataset.permissionId = id;
      chatCtx.S.toolCards[cardKey] = pendingCard;
      chatCtx.S.toolCards[toolCallId] = pendingCard;
      chatCtx.S.toolCards[tool + '_idx_' + chatCtx.S._toolIdCounter] = pendingCard;
      chatCtx.S._toolQueue.push({ key: cardKey, toolName: tool, id: toolCallId });
    }
  } else {
    if (id) {
      if (!pendingCard.dataset.toolCallId) {
        pendingCard.dataset.toolCallId = toolCallId;
      }
      pendingCard.dataset.permissionId = id;
      chatCtx.S.toolCards[toolCallId] = pendingCard;
    }
  }

  var targetParent = effectiveBody;
  var isEmbedded = false;

  // Keep actionable controls mounted independently of disposable tool details.
  if (pendingCard && !pendingCard._toolEntry && pendingCard.dataset.toolName === tool) {
    var cardBody = pendingCard.querySelector('.cr-tool-card-body') || pendingCard.querySelector('.cr-terminal-container');
    if (cardBody) {
      targetParent = cardBody;
      isEmbedded = true;
      pendingCard.open = true;
      pendingCard.dataset.hasPermission = '1';
    }
  }

  function onPermActionClick(ev) {
    handlePermissionActionClick(chatCtx, id, tool, ownerSessionId || chatCtx.convId, ev);
  }
  var d = up.renderUnifiedPermissionCard(chatCtx, targetParent, {
    id: id,
    tool: tool,
    target: subtitle,
    args: sanitizedArgs,
    decision: 'pending',
    subagentName: args && args._subagentName ? args._subagentName : null,
    subagentRole: args && args._subagentRole ? args._subagentRole : null
  }, {
    isEmbedded: isEmbedded,
    onActionClick: onPermActionClick
  });
  if (pendingCard?._toolEntry) {
    groups.approval(pendingCard._toolEntry, true);
    var controls = d?.querySelector('.cr-permission-actions');
    if (controls) controls._approvalEntry = pendingCard._toolEntry;
  }
  cx.scrollBottom(chatCtx.msgList);
  updateAgentControlsPanel(chatCtx);
  return d;
}

function handlePermissionActionClick(chatCtx, id, tool, sessionId, e) {
  var btn = e.target.closest('[data-action]');
  if (!btn) return;
  var act = btn.dataset.action;
  var effectiveChatCtx = chatCtx;
  if (!effectiveChatCtx || !effectiveChatCtx.permissionQueue) {
    effectiveChatCtx = {
      msgList: (chatCtx && chatCtx.msgList) || null,
      controlsPanel: (chatCtx && chatCtx.controlsPanel) || null,
      convId: sessionId || (chatCtx && chatCtx.convId) || '',
      permissionQueue: (chatCtx && chatCtx.permissionQueue) || []
    };
  }
  resolvePermissionItem(effectiveChatCtx, id, act, tool);
}
