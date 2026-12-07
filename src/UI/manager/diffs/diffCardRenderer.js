// diffCardRenderer.js
// Computes line diffs and renders inline and subagent diff review cards.
// Pure functions, traditional function declarations only.

import * as cx from '../chats/chatContextState.js';
import * as ck from './checkpointRenderer.js';
import * as tx from '../tools/toolCardRenderer.js';

// ==========================================
// CHAT INLINE DIFF & SUBAGENT DIFF CARD RENDERER
// ==========================================

function buildDiffLines(originalText, modifiedText) {
  var origLines = String(originalText || '').split('\n');
  var modLines = String(modifiedText || '').split('\n');
  var m = origLines.length;
  var n = modLines.length;
  var diffLines = [];
  if (m === 0 && n === 0) return diffLines;
  if (m * n > 250000) {
    var prefix = 0;
    while (prefix < m && prefix < n && origLines[prefix] === modLines[prefix]) {
      diffLines.push({ type: 'context', oldLine: prefix + 1, newLine: prefix + 1, text: origLines[prefix] });
      prefix++;
    }
    var suffix = 0;
    while (suffix < (m - prefix) && suffix < (n - prefix) && origLines[m - 1 - suffix] === modLines[n - 1 - suffix]) {
      suffix++;
    }
    for (var oi = prefix; oi < m - suffix; oi++) {
      diffLines.push({ type: 'del', oldLine: oi + 1, newLine: null, text: origLines[oi] });
    }
    for (var mi = prefix; mi < n - suffix; mi++) {
      diffLines.push({ type: 'add', oldLine: null, newLine: mi + 1, text: modLines[mi] });
    }
    for (var si = 0; si < suffix; si++) {
      var oIdx = m - suffix + si;
      var mIdx = n - suffix + si;
      diffLines.push({ type: 'context', oldLine: oIdx + 1, newLine: mIdx + 1, text: origLines[oIdx] });
    }
    return diffLines;
  }

  var dp = [];
  for (var i = 0; i <= m; i++) {
    dp[i] = new Array(n + 1).fill(0);
  }
  for (var r = m - 1; r >= 0; r--) {
    for (var c = n - 1; c >= 0; c--) {
      if (origLines[r] === modLines[c]) {
        dp[r][c] = dp[r + 1][c + 1] + 1;
      } else {
        dp[r][c] = dp[r + 1][c] >= dp[r][c + 1] ? dp[r + 1][c] : dp[r][c + 1];
      }
    }
  }

  var iPos = 0;
  var jPos = 0;
  while (iPos < m && jPos < n) {
    if (origLines[iPos] === modLines[jPos]) {
      diffLines.push({ type: 'context', oldLine: iPos + 1, newLine: jPos + 1, text: origLines[iPos] });
      iPos++;
      jPos++;
    } else if (dp[iPos + 1][jPos] >= dp[iPos][jPos + 1]) {
      diffLines.push({ type: 'del', oldLine: iPos + 1, newLine: null, text: origLines[iPos] });
      iPos++;
    } else {
      diffLines.push({ type: 'add', oldLine: null, newLine: jPos + 1, text: modLines[jPos] });
      jPos++;
    }
  }
  while (iPos < m) {
    diffLines.push({ type: 'del', oldLine: iPos + 1, newLine: null, text: origLines[iPos] });
    iPos++;
  }
  while (jPos < n) {
    diffLines.push({ type: 'add', oldLine: null, newLine: jPos + 1, text: modLines[jPos] });
    jPos++;
  }
  return diffLines;
}

export function appendDiffCard(chatCtx, body, ev) {
  if (!body && (!chatCtx || !chatCtx.msgList)) return;
  var diffId = ev.id || 'diff_' + Date.now();
  var filePath = ev.file_path || 'unknown';
  var isNew = ev.is_new_file || false;
  var originalText = ev.original_content || '';
  var modifiedText = ev.new_content || '';
  var toolName = ev.tool || 'edit';

  var diffLines = buildDiffLines(originalText, modifiedText);

  var additions = 0;
  var deletions = 0;
  for (var dli = 0; dli < diffLines.length; dli++) {
    if (diffLines[dli].type === 'add') additions++;
    else if (diffLines[dli].type === 'del') deletions++;
  }

  var card = cx.mk('div', 'cr-diff-card');
  card.dataset.diffId = diffId;
  card.dataset.diffStatus = 'pending';
  card.dataset.filePath = filePath;
  card.dataset.sessionId = ev.sessionId || (chatCtx && chatCtx.convId) || '';

  var head = cx.mk('div', 'cr-diff-head');
  var subagentTag = (ev.subagentName || ev.agentName || (ev.agentType === 'subagent' ? 'Subagent' : ''));
  var subagentBadge = subagentTag ? ('<span class="cr-tool-badge" style="margin-left:6px;font-size:10px;padding:2px 6px;background:rgba(255,255,255,0.08);border-radius:3px;color:var(--vscode-descriptionForeground,#888);">' + cx.esc(subagentTag) + '</span>') : '';
  head.innerHTML =
    cx.I.file +
    '<span class="cr-diff-title">' + cx.esc(filePath) + subagentBadge + '</span>' +
    '<span class="cr-diff-stats">' +
      '<span class="cr-diff-stat-add">+' + additions + '</span>' +
      '<span class="cr-diff-stat-del">-' + deletions + '</span>' +
    '</span>';
  card.appendChild(head);

  var details = cx.mk('details', 'cr-diff-details');
  details.open = true;

  var summary = cx.mk('summary', 'cr-diff-summary');
  summary.textContent = isNew ? 'New File' : 'View Changes';
  details.appendChild(summary);

  var diffBody = cx.mk('div', 'cr-diff-body');
  var maxLineNum = Math.max(originalText.split('\n').length, modifiedText.split('\n').length);
  var lineDigitWidth = String(maxLineNum).length;

  for (var li = 0; li < diffLines.length; li++) {
    var dl = diffLines[li];
    var lineEl = cx.mk('div', 'cr-diff-line');
    var oldNum = dl.oldLine ? cx.padNum(dl.oldLine, lineDigitWidth) : '';
    var newNum = dl.newLine ? cx.padNum(dl.newLine, lineDigitWidth) : '';

    if (dl.type === 'context') {
      lineEl.classList.add('cr-diff-line-context');
      lineEl.innerHTML =
        '<span class="cr-diff-ln">' + cx.padNum(dl.oldLine, lineDigitWidth) + '</span>' +
        '<span class="cr-diff-ln">' + cx.padNum(dl.newLine, lineDigitWidth) + '</span>' +
        '<span class="cr-diff-code">' + cx.esc(dl.text) + '</span>';
    } else if (dl.type === 'del') {
      lineEl.classList.add('cr-diff-line-del');
      lineEl.innerHTML =
        '<span class="cr-diff-ln">' + oldNum + '</span>' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-code">' + cx.esc(dl.text) + '</span>';
    } else if (dl.type === 'add') {
      lineEl.classList.add('cr-diff-line-add');
      lineEl.innerHTML =
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-ln">' + newNum + '</span>' +
        '<span class="cr-diff-code">' + cx.esc(dl.text) + '</span>';
    }
    diffBody.appendChild(lineEl);
  }

  details.appendChild(diffBody);
  card.appendChild(details);

  var actions = cx.mk('div', 'cr-diff-actions');
  actions.innerHTML =
    '<button class="cr-btn cr-btn-allow cr-diff-accept" data-diff-id="' + cx.esc(diffId) + '">Accept</button>' +
    '<button class="cr-btn cr-btn-deny cr-diff-reject" data-diff-id="' + cx.esc(diffId) + '">Reject</button>' +
    '<button class="cr-diff-full-btn" data-diff-id="' + cx.esc(diffId) + '" title="Open in VS Code diff editor">Open Full Diff</button>' +
    '<span class="cr-diff-status" style="display:none"></span>';
  card.appendChild(actions);

  function onDiffAccept() { handleDiffAcceptClick(diffId, card, chatCtx.controlsPanel, chatCtx.msgList, ev.sessionId || chatCtx.convId); }
  actions.querySelector('.cr-diff-accept').onclick = onDiffAccept;
  function onDiffReject() { handleDiffRejectClick(diffId, card, chatCtx.controlsPanel, chatCtx.msgList, ev.sessionId || chatCtx.convId); }
  actions.querySelector('.cr-diff-reject').onclick = onDiffReject;
  function onDiffFull() { handleDiffFullClick(diffId, ev.sessionId || chatCtx.convId); }
  actions.querySelector('.cr-diff-full-btn').onclick = onDiffFull;

  var targetParent = body;
  var pendingCard = null;
  if (ev.toolCallId && chatCtx.S && chatCtx.S.toolCards && chatCtx.S.toolCards[ev.toolCallId]) {
    pendingCard = chatCtx.S.toolCards[ev.toolCallId];
  }
  if (!pendingCard && chatCtx.S) {
    pendingCard = tx.findPendingCardByToolName(chatCtx.S, toolName) || tx.getLastPendingCard(chatCtx.S);
  }
  if (pendingCard) {
    pendingCard.open = true;
    var cardBody = pendingCard.querySelector('.cr-tool-card-body');
    if (cardBody) {
      targetParent = cardBody;
      var argsBlock = cardBody.querySelector('.cr-tool-card-args-block');
      if (argsBlock) argsBlock.style.display = 'none';
      var inputBlock = cardBody.querySelector('.cr-tool-card-input-block');
      if (inputBlock) inputBlock.style.display = 'none';
    }
  }
  if (!targetParent && chatCtx.msgList) {
    var botWrappers = chatCtx.msgList.querySelectorAll('.cr-bot-body');
    if (botWrappers.length > 0) {
      targetParent = botWrappers[botWrappers.length - 1];
    } else {
      targetParent = chatCtx.msgList;
    }
  }
  if (targetParent) {
    targetParent.appendChild(card);
  }
  cx.scrollBottom(chatCtx.msgList);
  cx.hooks.updateAgentControlsPanel(chatCtx);
}

export function appendSubagentDiffPermissionCard(chatCtx, body, ev) {
  if (!chatCtx || !chatCtx.msgList) return null;
  var effectiveBody = body || (chatCtx.S && chatCtx.S.botBody);
  if (!effectiveBody) {
    var botWrappers = chatCtx.msgList.querySelectorAll('.cr-bot-body');
    if (botWrappers.length > 0) {
      effectiveBody = botWrappers[botWrappers.length - 1];
    } else {
      effectiveBody = chatCtx.msgList;
    }
  }
  var diffId = ev.id || ('diff_' + Date.now());
  var filePath = ev.file_path || 'unknown';
  var toolName = ev.tool || 'write_file';
  var subName = ev.subagentName || ev.agentName || 'Subagent';
  var subRole = (ev.subagentRole || ev.role || 'coder').toUpperCase();
  var displayName = '[' + subRole + ': ' + subName + '] ' + tx.formatToolName(toolName);

  var additions = 0;
  var deletions = 0;
  if (ev.original_content != null || ev.new_content != null) {
    var diffLines = buildDiffLines(ev.original_content || '', ev.new_content || '');
    for (var dli = 0; dli < diffLines.length; dli++) {
      if (diffLines[dli].type === 'add') additions++;
      else if (diffLines[dli].type === 'del') deletions++;
    }
  }

  var card = cx.mk('div', 'cr-permission-card cr-diff-card cr-diff-permission-card');
  card.dataset.diffId = diffId;
  card.dataset.diffStatus = 'pending';
  card.dataset.tool = toolName;
  card.dataset.toolDisplayName = displayName;
  card.dataset.filePath = filePath;
  card.dataset.sessionId = ev.sessionId || (chatCtx && chatCtx.convId) || '';

  var shieldSvg = '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="#eab308" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';

  var statsText = '';
  if (additions > 0 || deletions > 0) {
    statsText = ' (+' + additions + ' -' + deletions + ')';
  } else if (ev.is_new_file) {
    statsText = ' (New File)';
  }

  card.innerHTML =
    '<div class="cr-permission-head">' +
      shieldSvg +
      '<span class="cr-permission-title">Permission Required</span>' +
      '<span class="cr-perm-tool-badge">' + cx.esc(displayName) + '</span>' +
    '</div>' +
    '<div class="cr-permission-body">' +
      '<div class="cr-permission-target">File Change: <strong>' + cx.esc(filePath) + '</strong>' + cx.esc(statsText) + '</div>' +
    '</div>' +
    '<div class="cr-diff-actions cr-permission-actions" id="actions-' + cx.esc(diffId) + '">' +
      '<button type="button" class="cr-btn cr-btn-allow cr-diff-accept" data-diff-id="' + cx.esc(diffId) + '" title="Accept this file change">Accept</button>' +
      '<button type="button" class="cr-btn cr-btn-deny cr-diff-reject" data-diff-id="' + cx.esc(diffId) + '" title="Reject this file change">Reject</button>' +
      '<span class="cr-permission-divider"></span>' +
      '<button type="button" class="cr-diff-full-btn" data-diff-id="' + cx.esc(diffId) + '" title="Open in VS Code diff editor">Open Full Diff</button>' +
      '<span class="cr-diff-status" style="display:none"></span>' +
    '</div>';

  function onDiffAccept() {
    handleDiffAcceptClick(diffId, card, chatCtx.controlsPanel, chatCtx.msgList, ev.sessionId || chatCtx.convId);
    try {
      var subCard = document.querySelector('#subagents-area-container .cr-diff-card[data-diff-id="' + cx.escapeAttrVal(diffId) + '"]');
      if (subCard) {
        setDiffCardStatus(subCard, 'approved');
      }
    } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
  }
  function onDiffReject() {
    handleDiffRejectClick(diffId, card, chatCtx.controlsPanel, chatCtx.msgList, ev.sessionId || chatCtx.convId);
    try {
      var subCard = document.querySelector('#subagents-area-container .cr-diff-card[data-diff-id="' + cx.escapeAttrVal(diffId) + '"]');
      if (subCard) {
        setDiffCardStatus(subCard, 'rejected');
      }
    } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
  }
  function onDiffFull() {
    handleDiffFullClick(diffId, ev.sessionId || chatCtx.convId);
  }

  var acceptBtn = card.querySelector('.cr-diff-accept');
  if (acceptBtn) acceptBtn.onclick = onDiffAccept;
  var rejectBtn = card.querySelector('.cr-diff-reject');
  if (rejectBtn) rejectBtn.onclick = onDiffReject;
  var fullBtn = card.querySelector('.cr-diff-full-btn');
  if (fullBtn) fullBtn.onclick = onDiffFull;

  effectiveBody.appendChild(card);
  cx.scrollBottom(chatCtx.msgList);
  cx.hooks.updateAgentControlsPanel(chatCtx);
  cx.syncShortcutHints(card);
  return card;
}

function handleDiffAcceptClick(diffId, card, controlsPanel, msgList, sessionId) {
  if (!window.VSCODE_API) return;
  window.VSCODE_API.postMessage({ type: 'acceptDiff', diffId: diffId, sessionId: sessionId });
  setDiffCardStatus(card, 'approved');
  var activeCtx = window._activeChatCtx || { controlsPanel: controlsPanel, msgList: msgList, convId: sessionId };
  cx.hooks.updateAgentControlsPanel(activeCtx);
  if (typeof ck.updateSubagentDiffStatus === 'function') {
    ck.updateSubagentDiffStatus(sessionId, diffId, 'approved');
  }
  try {
    var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + cx.escapeAttrVal(diffId) + '"]');
    for (var ci = 0; ci < allCards.length; ci++) {
      setDiffCardStatus(allCards[ci], 'approved');
    }
  } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
}

function handleDiffRejectClick(diffId, card, controlsPanel, msgList, sessionId) {
  if (!window.VSCODE_API) return;
  window.VSCODE_API.postMessage({ type: 'rejectDiff', diffId: diffId, sessionId: sessionId });
  setDiffCardStatus(card, 'rejected');
  var activeCtx = window._activeChatCtx || { controlsPanel: controlsPanel, msgList: msgList, convId: sessionId };
  cx.hooks.updateAgentControlsPanel(activeCtx);
  if (typeof ck.updateSubagentDiffStatus === 'function') {
    ck.updateSubagentDiffStatus(sessionId, diffId, 'rejected');
  }
  try {
    var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + cx.escapeAttrVal(diffId) + '"]');
    for (var ci = 0; ci < allCards.length; ci++) {
      setDiffCardStatus(allCards[ci], 'rejected');
    }
  } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
}

function handleDiffFullClick(diffId, sessionId) {
  if (!window.VSCODE_API) return;
  window.VSCODE_API.postMessage({ type: 'openDiffEditor', diffId: diffId, sessionId: sessionId });
}

export function setDiffCardStatus(card, status) {
  if (!card) return;
  card.dataset.diffStatus = status;
  var acceptBtn = card.querySelector('.cr-diff-accept');
  var rejectBtn = card.querySelector('.cr-diff-reject');
  var fullBtn = card.querySelector('.cr-diff-full-btn');
  var divider = card.querySelector('.cr-permission-divider');
  var statusEl = card.querySelector('.cr-diff-status');
  var actionsContainer = card.querySelector('.cr-diff-actions');
  if (acceptBtn) {
    if (typeof acceptBtn.remove === 'function') acceptBtn.remove();
    else acceptBtn.style.display = 'none';
  }
  if (rejectBtn) {
    if (typeof rejectBtn.remove === 'function') rejectBtn.remove();
    else rejectBtn.style.display = 'none';
  }
  if (fullBtn) {
    if (typeof fullBtn.remove === 'function') fullBtn.remove();
    else fullBtn.style.display = 'none';
  }
  if (divider) {
    if (typeof divider.remove === 'function') divider.remove();
    else divider.style.display = 'none';
  }
  if (actionsContainer && actionsContainer.classList && typeof actionsContainer.classList.remove === 'function') {
    actionsContainer.classList.remove('cr-permission-actions');
  }
  var isOk = (status === 'accepted' || status === 'approved' || status === 'applied');
  if (!statusEl && actionsContainer) {
    statusEl = document.createElement('span');
    actionsContainer.appendChild(statusEl);
  }
  if (statusEl) {
    statusEl.style.display = 'inline-block';
    statusEl.textContent = isOk ? (status === 'applied' ? '✓ Applied' : '✓ Approved') : '✗ Rejected';
    statusEl.className = 'cr-diff-status cr-permission-status ' + (isOk ? 'allowed cr-diff-status--approved' : 'denied cr-diff-status--rejected');
  }
  var diffDet = card.querySelector('.cr-diff-details');
  if (diffDet && diffDet.dataset.userOpened !== 'true') {
    diffDet.open = false;
  }
}
