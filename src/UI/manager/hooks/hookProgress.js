// ==========================================
// CHAT-SCOPED HOOK PROGRESS
// ==========================================
import * as cp from '../diffs/checkpointRenderer.js';

var recent = new Map();

function turnKey(id, promptId) {
  return JSON.stringify([id, promptId]);
}

// Keep only expansion keys in the webview layout, never command output.
function restoreDropdown(panel, parent) {
  var api = window.VSCODE_API;
  if (!api?.getState || !api.setState || !parent.dataset.hookChat || !parent.dataset.hookPrompt) return;
  var key = turnKey(parent.dataset.hookChat, parent.dataset.hookPrompt);
  panel.open = Boolean(api.getState()?.openHookTurns?.includes(key));
  function remember() {
    if (!panel.isConnected) return;
    var state = api.getState() || {};
    var keys = new Set(state.openHookTurns || []);
    if (keys.has(key) === panel.open) return;
    if (panel.open) keys.add(key);
    else keys.delete(key);
    api.setState({ ...state, openHookTurns: Array.from(keys).slice(-100) });
  }
  // Capture clicks synchronously, before a chat switch can detach this reply.
  function toggleSummary(event) {
    event.preventDefault();
    panel.open = !panel.open;
    remember();
  }
  panel.querySelector('summary').addEventListener('click', toggleSummary);
  panel.addEventListener('toggle', remember);
}

function trigger(event) {
  return String(event || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

// Keep unfinished executions in memory only. The host persists the final rows.
function active(row) {
  return row.status === 'running' || row.status === 'queued';
}

export function lastPrompt(conversation) {
  var messages = conversation?.messages || [];
  for (var i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && !messages[i].isSystemFeedback) return messages[i];
  }
}

function byStart(a, b) {
  return String(a.startedAt || a.timestamp || '').localeCompare(String(b.startedAt || b.timestamp || ''));
}

// Remounts replace message objects. Reconcile by execution ID across snapshots.
export function rowsFor(prompt, id) {
  var rows = new Map();
  for (var row of recent.get(turnKey(id, prompt?.msgId)) || []) rows.set(row.executionId, row);
  for (var saved of prompt?.hookRuns || []) {
    if (!saved?.executionId || active(saved)) continue;
    var live = rows.get(saved.executionId);
    if (saved.status !== 'interrupted' || !live || active(live)) rows.set(saved.executionId, saved);
  }
  return Array.from(rows.values()).sort(byStart);
}

export function receive(event) {
  var id = event.rootSessionId || event.parentSessionId || event.conversationId || event.sessionId;
  var chat = window._chatCtxRegistry?.[id];
  var conversation = chat?.conversation;
  if (!conversation) {
    for (var item of window.getDashboardConversations?.() || []) {
      if (item.id === id) conversation = item;
    }
  }
  if (!id || !event.hook?.executionId) return;
  var prompt;
  if (event.hookPromptId) {
    for (var message of conversation?.messages || []) {
      if (message.msgId === event.hookPromptId && message.role === 'user') prompt = message;
    }
  } else if (event.runId && event.runId === chat?.S?.runId) prompt = lastPrompt(conversation);
  var promptId = event.hookPromptId || prompt?.msgId;
  if (!promptId) return;
  var key = turnKey(id, promptId);
  var rows = rowsFor(prompt || { msgId: promptId }, id);
  var hook = event.hook;
  var index = -1;
  for (var i = 0; i < rows.length; i++) {
    if (hook.executionId && rows[i].executionId === hook.executionId) index = i;
  }
  if (index < 0) rows.push(hook);
  else {
    if (!active(rows[index]) && (rows[index].status !== 'interrupted' || active(hook))) return;
    if (rows[index].status === 'running' && hook.status === 'queued') return;
    rows[index] = hook;
  }
  rows.sort(byStart);
  recent.delete(key);
  recent.set(key, rows);
  if (recent.size > 32) {
    for (var [oldKey, oldRows] of recent) {
      if (!oldRows.some(active)) {
        recent.delete(oldKey);
        break;
      }
    }
  }
  if (prompt && !active(hook)) {
    prompt.hookRuns = [];
    for (var row of rows) if (!active(row)) prompt.hookRuns.push(row);
  }
  var body = mountedTurn(chat?.msgList, { msgId: promptId });
  if (body) render(body, rows);
}

// Continue can follow a replay or an extra status row below the original reply.
export function mountedTurn(list, prompt) {
  if (!prompt?.msgId || !list?.querySelectorAll) return null;
  for (var body of list.querySelectorAll('.cr-bot-body[data-hook-prompt]')) {
    if (body.dataset.hookPrompt === prompt.msgId) return body;
  }
  return null;
}

export function bindTurn(body, prompt, id) {
  if (body?.dataset && id) body.dataset.hookChat = id;
  if (body?.dataset && prompt?.msgId) body.dataset.hookPrompt = prompt.msgId;
}

export function render(parent, rows) {
  if (!parent || !rows?.length) return;
  var panel = parent.querySelector('.cr-hook-progress');
  if (!panel) {
    panel = document.createElement('details');
    panel.className = 'cr-hook-progress';
    var summary = document.createElement('summary');
    summary.setAttribute('aria-live', 'polite');
    summary.setAttribute('aria-atomic', 'true');
    var heading = document.createElement('span');
    heading.className = 'cr-hook-heading';
    heading.append(document.createElement('strong'), document.createElement('span'));
    summary.appendChild(heading);
    var runs = document.createElement('div');
    runs.className = 'cr-hook-runs';
    panel.append(summary, runs);
    parent.appendChild(panel);
    restoreDropdown(panel, parent);
  }
  var summary = summarize(rows);
  panel.hidden = false;
  panel.dataset.status = summary.status;
  var heading = panel.querySelector('.cr-hook-heading');
  heading.firstElementChild.textContent = 'Hook executions (' + rows.length + ')';
  heading.lastElementChild.textContent = summary.text;
  updateEntries(panel.querySelector('.cr-hook-runs'), rows);
}

function owner(row) {
  if (!row.subagentId) return row.agentName || 'Main agent';
  var name = row.agentName || row.subagentId;
  return 'Subagent · ' + name + (name === row.subagentId ? '' : ' (' + row.subagentId + ')');
}

export function summarize(rows) {
  var running = [];
  var queued = [];
  var recovered = new Set();
  var alerts = [];
  var cancelled = [];
  var skipped = [];
  for (var row of rows) {
    if (row.status === 'running') running.push(row);
    if (row.status === 'queued') queued.push(row);
    if (row.status === 'cancelled') cancelled.push(row);
    if (row.status === 'skipped') skipped.push(row);
  }
  for (var attempt of rows) {
    if (attempt.retryOf && ['passed', 'failed', 'timeout'].includes(attempt.status)) recovered.add(attempt.retryOf);
  }
  for (var row of rows) {
    if (!recovered.has(row.executionId) && ['interrupted', 'invalid', 'failed', 'timeout', 'approval required'].includes(row.status)) alerts.push(row);
  }
  var current = running[0] || queued[0] || alerts[0] || cancelled[0] || skipped[0] || rows.at(-1);
  var label = running.length ? 'Running hook' : 'Hook ' + current.status;
  if (running.length > 1) label = running.length + ' hooks running';
  var status = active(current) ? current.status : alerts.length ? 'failed' : current.status;
  if (current.retryOf) label += ' (retry)';
  if (queued.length && !running.length) label = queued.length + ' queued';
  if (!active(current) && rows.length > 1) {
    if (alerts.length) label = 'Needs attention';
    else if (cancelled.length) label = cancelled.length + ' cancelled';
    else if (skipped.length) label = skipped.length + ' skipped';
    else label = 'Passed';
  }
  var text = label + ' · ' + owner(current) + ' · ' + current.name + ' · ' + trigger(current.event) +
    (running.length && queued.length ? ' · ' + queued.length + ' queued' : '') +
    (alerts.length && (active(current) || alerts.length > 1) ? ' · ' + alerts.length + (alerts.length === 1 ? ' alert' : ' alerts') : '');
  return { status, text };
}

// Preserve scroll, selection and checkpoint controls when a sibling finishes.
function updateEntries(body, rows) {
  var entries = new Map();
  for (var child of body.children) entries.set(child.dataset.executionId, child);
  var index = 0;
  for (var item of rows) {
    var entry = entries.get(item.executionId);
    entries.delete(item.executionId);
    if (!entry) {
      entry = document.createElement('div');
      entry.dataset.executionId = item.executionId;
    }
    if (body.children[index] !== entry) body.insertBefore(entry, body.children[index] || null);
    index++;
    if (entry.dataset.status === item.status) continue;
    entry.replaceChildren();
    var title = document.createElement('strong');
    title.textContent = item.name + ' · ' + item.status + (item.retryOf ? ' (retry)' : '');
    entry.dataset.status = item.status;
    if (item.subagentId) entry.dataset.subagentId = item.subagentId;
    var detail = document.createElement('pre');
    detail.textContent = [owner(item), trigger(item.event), item.target, item.code != null && item.code !== 0 ? 'Exit code ' + item.code : '', item.durationMs != null ? item.durationMs + ' ms' : '', item.output].filter(Boolean).join('\n');
    entry.append(title, detail);
    if (item.checkpointId) cp.appendCheckpointUndoForCard(entry, item.checkpointId, item.filePath, item.name + ' · ' + item.filePath, item.sessionId);
  }
  for (var stale of entries.values()) stale.remove();
}
