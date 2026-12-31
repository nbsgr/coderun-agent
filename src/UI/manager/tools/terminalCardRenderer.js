// terminalCardRenderer.js
// Renders inline terminal execution cards, streams ANSI-cleaned output lines, and updates exit codes.
// Pure functions, traditional function declarations only.

import * as groups from './toolGroups.js';
import * as cx from '../chats/chatContextState.js';
import * as tx from './toolCardRenderer.js';

// ==========================================
// CHAT INLINE TERMINAL CARD RENDERER
// ==========================================

var TERM_STATUS_META = {
  running: { norm: 'running', label: 'Running', active: true },
  pending: { norm: 'pending', label: 'Pending', active: true },
  unknown: { norm: 'unknown', label: 'Exit code unavailable', active: false },
  waiting: { norm: 'waiting', label: 'Waiting', active: true },
  succeeded: { norm: 'success', label: 'Completed', active: false },
  success: { norm: 'success', label: 'Completed', active: false },
  completed: { norm: 'success', label: 'Completed', active: false },
  denied: { norm: 'denied', label: '✗ Denied', active: false },
  timeout: { norm: 'timeout', label: 'Timed Out', active: false },
  timed_out: { norm: 'timeout', label: 'Timed Out', active: false },
  stopped: { norm: 'stopped', label: 'Stopped', active: false },
  cancelled: { norm: 'cancelled', label: 'Cancelled', active: false },
  interrupted: { norm: 'interrupted', label: 'Interrupted', active: false },
  error: { norm: 'error', label: 'Failed', active: false },
  failed: { norm: 'error', label: 'Failed', active: false }
};

function resolveTerminalStatusMeta(statusVal) {
  var key = String(statusVal || '').toLowerCase();
  return TERM_STATUS_META[key] || TERM_STATUS_META.unknown;
}

export function appendTerminalCard(S, msgList, body, cardKey, toolName, args, status, result) {
  if (!body) return null;
  status = status || 'pending';
  var meta = resolveTerminalStatusMeta(status);

  var card = cx.mk('details', 'cr-tool-card cr-tool-card--' + meta.norm + ' cr-terminal-details');
  card.open = meta.active;
  card.dataset.cardKey = cardKey;
  card.dataset.toolName = 'run_terminal';
  card.dataset.status = meta.norm;
  var resultTaskId = result && (result.task_id || result.taskId || result.terminalId);
  if (resultTaskId) {
    card.dataset.taskId = resultTaskId;
  }

  var displayName = tx.formatToolName('run_terminal');
  card.dataset.toolDisplayName = displayName;
  var subtitle = tx.getToolSubtitle('run_terminal', args);
  var iconHtml = tx.getToolIcon('run_terminal');

  var statusLabel = meta.label;
  var statusClass = 'cr-tool-card-status--' + meta.norm;
  var iconClass = 'cr-tool-card-icon--' + meta.norm;

  var isBg = !!(args && (args.background === true || args.is_background === true || args.isDaemon === true));
  if (isBg) {
    card.dataset.isBackground = 'true';
  } else {
    card.dataset.isBackground = 'false';
  }
  var termTag = isBg ? 'CodeRun(BG)' : 'CodeRun(main)';
  var termBadgeMod = isBg ? 'cr-term-badge-tag--bg' : 'cr-term-badge-tag--main';
  var termBadgeHtml = '<span class="cr-tool-badge cr-term-badge-tag ' + termBadgeMod + '" title="Terminal: ' + cx.esc(termTag) + '">' + cx.esc(termTag) + '</span>';

  var head = cx.mk('summary', 'cr-tool-card-head');
  head.innerHTML =
    '<span class="cr-tool-card-icon ' + iconClass + '">' + (meta.active ? cx.I.spin : iconHtml) + '</span>' +
    '<span class="cr-tool-card-title-group">' +
      '<span class="cr-tool-card-title-row">' +
        '<span class="cr-tool-card-title">' + cx.esc(displayName) + '</span>' +
        termBadgeHtml +
      '</span>' +
      (subtitle ? '<span class="cr-tool-card-subtitle" title="' + cx.esc(subtitle) + '">' + cx.esc(subtitle) + '</span>' : '') +
    '</span>' +
    '<span class="cr-tool-card-status ' + statusClass + '">' + cx.esc(statusLabel) + '</span>' +
    '<span class="cr-tool-card-chevron">' + cx.I.chevron + '</span>';
  card.appendChild(head);

  if (S.headerOnly) {
    body.appendChild(card);
    return card;
  }
  var container = cx.mk('div', 'cr-terminal-container cr-terminal-container--' + status);
  
  var command = (args && (args.command || args.cmd || args.commandLine)) || '';
  var headBar = cx.mk('div', 'cr-terminal-header');
  headBar.innerHTML =
    '<span class="cr-terminal-status-dot"></span>' +
    '<span class="cr-terminal-header-title">[' + cx.esc(termTag) + '] ' + cx.esc(command) + '</span>' +
    '<span class="cr-terminal-header-icon">' + cx.I.terminal + '</span>';
  container.appendChild(headBar);

  var cardBody = cx.mk('div', 'cr-terminal-body');
  container.appendChild(cardBody);
  card.appendChild(container);
  body.appendChild(card);

  if (result) {
    var exitCode = result.exit_code != null ? result.exit_code : result.exitCode;
    var duration = result.duration_ms || result.durationMs;
    updateTerminalCardResult(card, status, result);
    setTerminalCardStatus(card, status, exitCode, duration, result);
  }

  var termId = card.dataset.terminalId || 'card_' + Date.now();
  if (!S._terminalCards) S._terminalCards = {};
  if (!S._terminalCardOrder) S._terminalCardOrder = [];
  if (!S.toolCards) S.toolCards = {};
  S._terminalCards[termId] = card;
  if (resultTaskId) {
    S._terminalCards[resultTaskId] = card;
  }
  S.toolCards[cardKey] = card;
  if (S._terminalCardOrder.indexOf(termId) === -1) {
    S._terminalCardOrder.push(termId);
  }

  groups.register(S, body, card, args, result);
  if (!S.isHistoryReplay) cx.scrollBottom(msgList);
  return card;
}

export function reuseOrCreateTerminalCard(S, msgList, toolName, toolArgs, toolId, toolIndex) {
  if (typeof toolArgs === 'string') {
    try {
      toolArgs = JSON.parse(toolArgs);
    } catch (_) { console.debug('[CHATSPACE] Non-fatal error:', _); }
  }
  var iter = S.iterationCount || 0;
  var idKey = toolId || '';
  var indexKey = (toolIndex !== undefined && toolIndex !== null)
    ? ('iter_' + iter + '_' + toolName + '_idx_' + toolIndex)
    : (idKey || ('iter_' + iter + '_' + toolName + '_anon_' + (++S._toolIdCounter)));

  var card = (idKey && S.toolCards[idKey]) || S.toolCards[indexKey];
  if (idKey && card?.dataset.toolCallId && card.dataset.toolCallId !== idKey) card = null;
  if (card) {
    if (card._toolEntry?.data) card._toolEntry.data.args = toolArgs;
    if (idKey) {
      S._seenToolIds[idKey] = true;
      card.dataset.toolCallId = idKey;
      S.toolCards[idKey] = card;
    }
    return card;
  }

  var existingCard = tx.findPendingCardByToolName(S, toolName, toolId, indexKey);
  if (existingCard) {
    existingCard.dataset.streamSlot = indexKey;
    S._seenToolIds[indexKey] = true;
    if (idKey) {
      S._seenToolIds[idKey] = true;
      existingCard.dataset.toolCallId = idKey;
      S.toolCards[idKey] = existingCard;
    }
    S.toolCards[indexKey] = existingCard;
    return existingCard;
  }

  S._seenToolIds[indexKey] = true;
  if (idKey) S._seenToolIds[idKey] = true;

  cx.closeAllOpenCards(S);
  cx.closeCurrentContentBlock(S);

  var displayId = toolId || 'term_' + (++S._toolIdCounter);
  var cardKey = toolName + '_' + (++S._toolIdCounter) + '_' + Date.now();

  var targetMsgList = msgList || (window._activeChatCtx && window._activeChatCtx.msgList) || null;
  var cardElement = appendTerminalCard(S, targetMsgList, S.botBody, cardKey, toolName, toolArgs, 'pending', null);
  cardElement.dataset.streamSlot = indexKey;
  if (toolId) cardElement.dataset.toolCallId = toolId;
  cardElement.dataset.terminalId = '';
  S.toolCards[cardKey] = cardElement;
  if (displayId) S.toolCards[displayId] = cardElement;
  S.toolCards[indexKey] = cardElement;
  S._toolQueue.push({ key: cardKey, toolName: toolName, id: displayId });
  return cardElement;
}

export function appendTerminalCardOutput(msgList, card, cleanChunk) {
  if (!card || !cleanChunk) return;
  if (card._toolEntry?.data && !card._replaying) {
    var data = card._toolEntry.data;
    data.terminal = (data.terminal || '') + cleanChunk;
  }
  var bodyEl = card.querySelector('.cr-terminal-body');
  if (!bodyEl) return;

  var buffer = (card._termBuffer || '') + cleanChunk;
  var lines = buffer.split('\n');
  card._termBuffer = lines.pop();

  for (var li = 0; li < lines.length; li++) {
    var line = lines[li];
    var lineEl = cx.mk('div', 'cr-terminal-line cr-terminal-line--out');
    if (line.toLowerCase().includes('error') || line.toLowerCase().includes('fail')) {
      lineEl.className = 'cr-terminal-line cr-terminal-line--err';
    } else if (line.includes('?') || line.includes('(y/N)')) {
      lineEl.className = 'cr-terminal-line cr-terminal-line--prompt';
    }
    lineEl.textContent = line;
    bodyEl.appendChild(lineEl);
  }

  cx.scrollBottom(msgList);
}

export function setTerminalCardStatus(card, execStatus, exitCode, duration, extra) {
  if (!card) return;
  var meta = resolveTerminalStatusMeta(execStatus);
  var normStatus = meta.norm;
  card.dataset.status = normStatus;
  if (extra && (extra.task_id || extra.taskId || extra.terminalId)) {
    card.dataset.taskId = extra.task_id || extra.taskId || extra.terminalId;
  }
  
  var bodyEl = card.querySelector('.cr-terminal-body');
  if (bodyEl && card._termBuffer) {
    var remEl = cx.mk('div', 'cr-terminal-line cr-terminal-line--out');
    if (card._termBuffer.toLowerCase().includes('error') || card._termBuffer.toLowerCase().includes('fail')) {
      remEl.className = 'cr-terminal-line cr-terminal-line--err';
    }
    remEl.textContent = card._termBuffer;
    bodyEl.appendChild(remEl);
    card._termBuffer = '';
  }

  card.className = 'cr-tool-card cr-tool-card--' + normStatus + ' cr-terminal-details';

  var container = card.querySelector('.cr-terminal-container');
  if (container) {
    container.className = 'cr-terminal-container cr-terminal-container--' + normStatus;
  }

  var statusLabel = meta.label;
  var statusClass = 'cr-tool-card-status--' + normStatus;
  var iconClass = 'cr-tool-card-icon--' + normStatus;

  var statusEl = card.querySelector('.cr-tool-card-status');
  if (statusEl) {
    statusEl.className = 'cr-tool-card-status ' + statusClass;
    statusEl.textContent = statusLabel;
  }

  var iconEl = card.querySelector('.cr-tool-card-icon');
  if (iconEl) {
    iconEl.className = 'cr-tool-card-icon ' + iconClass;
    iconEl.innerHTML = meta.active ? cx.I.spin : tx.getToolIcon('run_terminal');
  }

  groups.sync(card, extra);
  if (!meta.active) {
    if (card.dataset.userOpened !== 'true') {
      card.open = false;
    }
  }
}

export function determineExecStatus(exitCode, duration, ev) {
  if (ev && (ev.stopped || ev.cancelled)) return 'stopped';
  if (ev && ev.error) return 'error';
  if (ev && ev.timedOut) return 'timeout';
  if (ev && ev.waitingForInput) return 'waiting';
  if (exitCode != null) {
    if (exitCode === 0) return 'success';
    return 'error';
  }
  if (ev && ev.message && (
    ev.message.toLowerCase().includes('error') ||
    ev.message.toLowerCase().includes('fail') ||
    ev.message.toLowerCase().includes('timed out')
  )) return 'error';
  if (ev?.status === 'running' || ev?.submitted) return 'running';
  return 'unknown';
}

export function updateTerminalCardResult(card, status, result) {
  if (!card) return;
  var exitCode = result ? (result.exit_code != null ? result.exit_code : result.exitCode) : null;
  var duration = result ? (result.duration_ms || result.durationMs) : 0;
  setTerminalCardStatus(card, status, exitCode, duration, result);

  var bodyEl = card.querySelector('.cr-terminal-body');
  if (!bodyEl) return;

  if (bodyEl.children.length > 0) {
    return;
  }

  var stdout = result.stdout || result.output || '';
  var stderr = result.stderr || '';

  if (stdout) {
    var outLines = stdout.split('\n');
    for (var oi = 0; oi < outLines.length; oi++) {
      if (oi === outLines.length - 1 && outLines[oi] === '') break;
      var lineEl = cx.mk('div', 'cr-terminal-line cr-terminal-line--out');
      var lineText = outLines[oi];
      if (lineText.toLowerCase().includes('error') || lineText.toLowerCase().includes('fail')) {
        lineEl.className = 'cr-terminal-line cr-terminal-line--err';
      }
      lineEl.textContent = lineText;
      bodyEl.appendChild(lineEl);
    }
  }

  if (stderr) {
    var errLines = stderr.split('\n');
    for (var ei = 0; ei < errLines.length; ei++) {
      if (ei === errLines.length - 1 && errLines[ei] === '') break;
      var lineEl = cx.mk('div', 'cr-terminal-line cr-terminal-line--err');
      lineEl.textContent = errLines[ei];
      bodyEl.appendChild(lineEl);
    }
  }
}
