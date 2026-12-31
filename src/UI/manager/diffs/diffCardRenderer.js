// diffCardRenderer.js
// Mounts file reviews inside the owning tool call for main and child agents.
// Pure functions, traditional function declarations only.

import * as groups from '../tools/toolGroups.js';
import * as cx from '../chats/chatContextState.js';
import * as tx from '../tools/toolCardRenderer.js';
import * as ud from './unifiedDiffCardRenderer.js';

// ==========================================
// CHAT INLINE DIFF & SUBAGENT DIFF CARD RENDERER
// ==========================================

export function appendDiffCard(chatCtx, body, ev) {
  var state = chatCtx.S;
  var diffId = ev.diffId || ev.id;
  if (!state || !diffId || !body) return;
  chatCtx.pendingDiffs ||= new Map();
  var toolName = ev.tool || 'edit';
  var key = ev.toolCallId || diffId;
  var card = state.toolCards[key];
  if (!card && !ev.toolCallId) card = tx.findPendingCardByToolName(state, toolName);
  if (!card) {
    card = tx.appendToolCard(state, chatCtx.msgList, body, key, toolName, { file_path: ev.file_path }, 'running', null);
    card.dataset.toolCallId = key;
    state.toolCards[key] = card;
  }
  var target = groups.revealApproval(card, true);
  if (!target) return;
  for (var mounted of target.querySelectorAll('.cr-diff-card')) {
    if (mounted.dataset.diffId === diffId) return mounted;
  }
  for (var block of target.querySelectorAll('.cr-tool-card-args-block, .cr-tool-card-input-block')) block.style.display = 'none';
  var snapshot = { ...ev, diffId, toolCallId: card.dataset.toolCallId || key };
  delete snapshot.deferred;
  chatCtx.pendingDiffs.set(diffId, snapshot);
  var sessionId = ev.sessionId || chatCtx.convId;
  function submit(type) {
    if (!window.VSCODE_API) return;
    for (var button of liveDiff.querySelectorAll('.cr-diff-actions button')) button.disabled = true;
    window.VSCODE_API.postMessage({ type, diffId, sessionId });
  }
  function accept() { submit('acceptDiff'); }
  function reject() { submit('rejectDiff'); }
  function full() { handleDiffFullClick(diffId, sessionId); }
  var liveDiff = ud.renderUnifiedDiffCard(chatCtx, target, snapshot, { onAccept: accept, onReject: reject, onFull: full });
  addSelection(liveDiff, diffId, sessionId);
  liveDiff._diffOwner = chatCtx;
  liveDiff._approvalEntry = card._toolEntry;
  if (card._toolEntry) {
    var data = card._toolEntry.data;
    data.result = { ...data.result, diffSnapshot: snapshot };
    groups.approval(card._toolEntry, true);
  }
  if (ev.childReview) liveDiff.classList.add('cr-diff-permission-card');
  cx.scrollBottom(chatCtx.msgList);
  cx.hooks.updateAgentControlsPanel(chatCtx);
  cx.syncShortcutHints(liveDiff);
  return liveDiff;
}

export function appendSubagentDiffPermissionCard(chatCtx, body, ev) {
  var key = 'child-review:' + ev.sessionId + ':' + (ev.diffId || ev.id);
  return appendDiffCard(chatCtx, body, { ...ev, toolCallId: key, childReview: true, subagentName: ev.subagentName || 'Subagent' });
}

function addSelection(card, diffId, sessionId) {
  var accept = card?.querySelector?.('.cr-diff-accept');
  if (!accept?.parentNode || !diffId) return;
  var button = document.createElement('button');
  button.textContent = 'Select changes';
  button.className = 'cr-btn cr-diff-select';
  function choose() { window.VSCODE_API.postMessage({ type: 'acceptDiff', diffId, sessionId, sections: true }); }
  button.onclick = choose;
  accept.parentNode.appendChild(button);
}

function handleDiffFullClick(diffId, sessionId) {
  if (!window.VSCODE_API) return;
  window.VSCODE_API.postMessage({ type: 'openDiffEditor', diffId: diffId, sessionId: sessionId });
}

export function setDiffCardStatus(card, status) {
  if (!card) return;
  card.dataset.diffStatus = status;
  var owner = card._diffOwner;
  owner?.pendingDiffs?.delete(card.dataset.diffId);
  card._diffOwner = null;
  if (card._approvalEntry) {
    groups.approval(card._approvalEntry, false);
    var result = card._approvalEntry.data?.result;
    if (result?.diffSnapshot) result.diffSnapshot = { ...result.diffSnapshot, status };
    var entry = card._approvalEntry;
    card._approvalEntry = null;
    if (result?.diffSnapshot?.childReview && owner) {
      var decision = status === 'rejected' ? 'denied' : status === 'interrupted' ? status : 'approved';
      tx.updateToolCard(owner, entry.card, decision, result);
    }
  }
  var heading = card.querySelector('.cr-permission-title');
  if (heading) heading.textContent = status === 'pending' ? 'Permission Required' : 'File change';
  var acceptBtn = card.querySelector('.cr-diff-accept');
  var rejectBtn = card.querySelector('.cr-diff-reject');
  var fullBtn = card.querySelector('.cr-diff-full-btn');
  var divider = card.querySelector('.cr-permission-divider');
  var statusEl = card.querySelector('.cr-diff-status');
  card.querySelector('.cr-diff-select')?.remove?.();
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
  var isOk = (status === 'partial' || status === 'accepted' || status === 'approved' || status === 'applied');
  if (!statusEl && actionsContainer) {
    statusEl = document.createElement('span');
    actionsContainer.appendChild(statusEl);
  }
  if (statusEl) {
    statusEl.style.display = 'inline-block';
    statusEl.textContent = status === 'interrupted' ? 'Interrupted' : status === 'partial' ? '✓ Selected changes approved' : isOk ? (status === 'applied' ? '✓ Applied' : '✓ Approved') : '✗ Rejected';
    statusEl.className = 'cr-diff-status cr-permission-status ' + (isOk ? 'allowed cr-diff-status--approved' : 'denied cr-diff-status--rejected');
  }
  var diffDet = card.querySelector('.cr-diff-details');
  if (diffDet && diffDet.dataset.userClosed === 'true') {
    diffDet.open = false;
  }
}
