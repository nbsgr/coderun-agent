// ==========================================
// UNIFIED DIFF CARD RENDERER (LIVE & RELOAD)
// ==========================================

import * as cx from '../chats/chatContextState.js';
import * as ck from './checkpointRenderer.js';

// Compute bounded line-by-line diff entries from original and modified text
function computeUnifiedDiffLines(originalText, modifiedText) {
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

// Render diff line rows into the card container
function populateDiffBodyLines(diffBody, diffLines, originalText, modifiedText) {
  var maxLineNum = Math.max(String(originalText || '').split('\n').length, String(modifiedText || '').split('\n').length);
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
}

// Parse a stored unified patch string into diff line entries when raw >50KB content is stripped
function parseUnifiedPatchToDiffLines(patchText) {
  var rows = String(patchText || '').split('\n');
  var out = [];
  var oldLn = 1;
  var newLn = 1;
  for (var i = 0; i < rows.length; i++) {
    var line = rows[i];
    if (line.indexOf('--- ') === 0 || line.indexOf('+++ ') === 0) continue;
    var hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLn = parseInt(hunkMatch[1], 10) || 1;
      newLn = parseInt(hunkMatch[2], 10) || 1;
      continue;
    }
    if (line.charAt(0) === '-') {
      out.push({ type: 'del', oldLine: oldLn++, newLine: null, text: line.slice(1) });
    } else if (line.charAt(0) === '+') {
      out.push({ type: 'add', oldLine: null, newLine: newLn++, text: line.slice(1) });
    } else if (line.charAt(0) === ' ') {
      out.push({ type: 'context', oldLine: oldLn++, newLine: newLn++, text: line.slice(1) });
    }
  }
  return out;
}

// Render a unified diff card from either live event data or persisted diffSnapshot state
export function renderUnifiedDiffCard(chatCtx, targetParent, diffState, handlers) {
  if (!targetParent || !diffState) return null;
  var diffId = diffState.diffId || diffState.id || ('diff_' + Date.now());
  var filePath = diffState.filePath || diffState.file_path || 'unknown';
  var isNew = Boolean(diffState.isNewFile || diffState.is_new_file);
  var originalText = diffState.original_content || '';
  var modifiedText = diffState.new_content || '';
  var status = diffState.partial ? 'partial' : diffState.status || 'pending';
  if (!handlers && status === 'pending') status = 'interrupted';
  var diffLines = (diffState.patch && !originalText && !modifiedText)
    ? parseUnifiedPatchToDiffLines(diffState.patch)
    : computeUnifiedDiffLines(originalText, modifiedText);

  var additions = typeof diffState.additions === 'number' ? diffState.additions : 0;
  var deletions = typeof diffState.deletions === 'number' ? diffState.deletions : 0;
  if (typeof diffState.additions !== 'number' || typeof diffState.deletions !== 'number') {
    additions = 0;
    deletions = 0;
    for (var dli = 0; dli < diffLines.length; dli++) {
      if (diffLines[dli].type === 'add') additions++;
      else if (diffLines[dli].type === 'del') deletions++;
    }
  }

  var card = cx.mk('div', 'cr-diff-card');
  card.id = 'diff_' + diffId;
  card.dataset.diffId = diffId;
  card.dataset.diffStatus = status;
  card.dataset.filePath = filePath;
  card.dataset.sessionId = diffState.sessionId || (chatCtx && chatCtx.convId) || '';

  var head = cx.mk('div', 'cr-diff-head');
  var subagentTag = diffState.subagentName || diffState.agentName || (diffState.agentType === 'subagent' ? 'Subagent' : '');
  var subagentBadge = subagentTag
    ? ('<span class="cr-tool-badge" style="margin-left:6px;font-size:10px;padding:2px 6px;background:rgba(255,255,255,0.08);border-radius:3px;color:var(--vscode-descriptionForeground,#888);">' + cx.esc(subagentTag) + '</span>')
    : '';
  head.innerHTML =
    cx.I.file +
    '<span class="cr-diff-title">' + cx.esc(filePath) + subagentBadge + '</span>' +
    '<span class="cr-diff-stats">' +
      '<span class="cr-diff-stat-add">+' + additions + '</span>' +
      '<span class="cr-diff-stat-del">-' + deletions + '</span>' +
    '</span>';
  card.appendChild(head);

  var details = cx.mk('details', 'cr-diff-details');
  details.open = diffState.openDetails !== undefined ? Boolean(diffState.openDetails) : true;

  var summary = cx.mk('summary', 'cr-diff-summary');
  summary.textContent = isNew ? 'New File' : 'View Changes';
  details.appendChild(summary);

  var diffBody = cx.mk('div', 'cr-diff-body');
  populateDiffBodyLines(diffBody, diffLines, originalText, modifiedText);
  details.appendChild(diffBody);
  card.appendChild(details);

  var actions = cx.mk('div', 'cr-diff-actions');
  if (status === 'pending') {
    actions.innerHTML =
      '<button class="cr-btn cr-btn-allow cr-diff-accept" data-diff-id="' + cx.esc(diffId) + '">Accept</button>' +
      '<button class="cr-btn cr-btn-deny cr-diff-reject" data-diff-id="' + cx.esc(diffId) + '">Reject</button>' +
      '<button class="cr-diff-full-btn" data-diff-id="' + cx.esc(diffId) + '" title="Open in VS Code diff editor">Open Full Diff</button>' +
      '<span class="cr-diff-status" style="display:none"></span>';
    if (handlers) {
      function onAccept() { handlers.onAccept(diffId, card); }
      function onReject() { handlers.onReject(diffId, card); }
      function onFull() { handlers.onFull(diffId); }
      actions.querySelector('.cr-diff-accept').onclick = onAccept;
      actions.querySelector('.cr-diff-reject').onclick = onReject;
      actions.querySelector('.cr-diff-full-btn').onclick = onFull;
    }
  } else {
    var isOk = status === 'partial' || status === 'accepted' || status === 'approved' || status === 'applied';
    var badgeText = status === 'interrupted' ? 'Interrupted' : status === 'partial' ? '✓ Selected changes approved' : isOk ? (status === 'applied' ? '✓ Applied' : '✓ Approved') : '✗ Rejected';
    var badgeClass = isOk ? 'allowed cr-diff-status--approved' : 'denied cr-diff-status--rejected';
    actions.innerHTML = '<span class="cr-diff-status cr-permission-status ' + badgeClass + '">' + badgeText + '</span>';
  }
  card.appendChild(actions);
  targetParent.appendChild(card);

  if (diffState.checkpointId && status !== 'rejected') {
    var undoLabel = diffState.checkpointLabel || ((isNew ? 'Created: ' : 'Edit: ') + filePath);
    ck.appendCheckpointUndoForCard(card, diffState.checkpointId, filePath, undoLabel, card.dataset.sessionId);
  }
  return card;
}
