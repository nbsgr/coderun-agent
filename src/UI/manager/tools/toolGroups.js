import * as requests from './toolDetailRequests.js';
import * as cx from '../chats/chatContextState.js';
import * as gs from './toolGroupStatus.js';
import * as bodies from './toolBodyLoader.js';
import * as tx from './toolCardRenderer.js';

export function boundary(state, event) {
  if (gs.isBoundary(event)) state.currentToolGroup = null;
}

function paint(group) {
  var meta = gs.aggregate(group.entries);
  for (var entry of group.entries) {
    if (entry.approval) meta = { status: 'pending', label: 'Approval required' };
  }
  group.el.dataset.status = meta.status;
  group.count.textContent = String(group.entries.length);
  group.badge.textContent = meta.label;
  group.badge.className = 'cr-tool-card-status cr-tool-card-status--' + meta.status;
  group.icon.innerHTML = meta.status === 'running' ? cx.I.spin : tx.getToolIcon('tool');
}

export function approval(entry, pending, decision) {
  if (!entry) return;
  entry.approval = pending;
  if (decision && entry.data && !entry.data.result?.permissionRecord) {
    entry.data.result ||= {};
    entry.data.result.permissionRecord = { id: entry.card?.dataset.toolCallId, tool: entry.name, target: entry.subtitle, decision };
  }
  paint(entry.group);
}

export function terminalDelivery(entry, expanded) {
  var terminalId = entry?.card?.dataset.terminalId;
  if (!terminalId || !entry.running || !entry.runId || !globalThis.window?.VSCODE_API) return;
  window.VSCODE_API.postMessage({ type: 'terminalDelivery', conversationId: entry.group.ctx.convId,
    terminalId, runId: entry.runId, expanded });
}

function onCardToggle(event) {
  var card = event.currentTarget;
  var entry = card._toolEntry;
  if (!entry || card !== entry.card) return;
  terminalDelivery(entry, card.open && entry.group.el.open);
  if (card.open && entry.group.el.open) bodies.load(entry);
  else if (!entry.approval) bodies.release(card);
}

function attach(entry, card) {
  entry.card = card;
  card._toolEntry = entry;
  card.addEventListener?.('toggle', onCardToggle);
}

function showHeaders(group) {
  for (var entry of group.entries) {
    if (!entry.card) attach(entry, bodies.mountHeader(entry, group.el));
    else if (entry.card.parentNode !== group.el) group.el.appendChild(entry.card);
    bodies.mountUndo(entry);
    if (entry.running && !entry.background && !entry.card.dataset.userClosed) {
      entry.card.open = true;
      bodies.load(entry);
    }
  }
}

// Pending decisions must remain reachable even when the user collapses the group.
export function revealApproval(card, diff) {
  var entry = card?._toolEntry;
  if (entry) {
    delete entry.group.el.dataset.userClosed;
    delete card.dataset.userClosed;
    entry.group.el.open = true;
    showHeaders(entry.group);
  }
  card.open = true;
  if (entry) bodies.load(entry);
  if (diff) card.dataset.hasDiff = '1';
  else card.dataset.hasPermission = '1';
  return card.querySelector('.cr-tool-card-body') || card.querySelector('.cr-terminal-container');
}

function releaseFinishedHeader(entry) {
  var state = entry.group.ctx.S;
  var card = entry.card;
  if (!card || (entry.live && (entry.running || entry.approval))) return;
  if (entry.live) {
    entry.id = card.dataset.toolCallId || entry.id;
    if (entry.id && entry.group.live) {
      if (!state.settledTools) state.settledTools = new Map();
      state.settledTools.set(entry.id, entry);
    }
    for (var registry of [state.toolCards, state.toolCallBlocks, state._terminalCards]) {
      for (var key of Object.keys(registry || {})) {
        if (registry[key] === card) delete registry[key];
      }
    }
    if (state.startingTerminal === card) state.startingTerminal = null;
    if (!entry.archive && entry.data && !entry.ref) {
      entry.archive = new Blob([JSON.stringify(entry.data)]);
      entry.data = null;
    }
  }
  card._toolEntry = null;
  entry.card = null;
}

export function settled(state, id) {
  if (!id) return null;
  return state.settledTools?.get(id);
}

function hideHeaders(group) {
  for (var entry of group.entries) {
    var card = entry.card;
    if (!card) continue;
    if (entry.approval) {
      terminalDelivery(entry, false);
      continue;
    }
    card.open = false;
    delete card.dataset.userOpened;
    terminalDelivery(entry, false);
    bodies.release(card);
    card.remove?.();
    if (!entry.live || (!entry.running && !['run_terminal', 'spawn_subagent', 'resume_subagent', 'subagent_response'].includes(entry.name))) {
      releaseFinishedHeader(entry);
    }
  }
  for (var bar of group.el.querySelectorAll(':scope > .cr-tool-undo-bar')) bar.remove();
}

function onGroupToggle(event) {
  var el = event.currentTarget;
  if (el.open) showHeaders(el._toolGroup);
  else hideHeaders(el._toolGroup);
}

function createGroup(ctx, parent, live) {
  var el = cx.mk('details', 'cr-tool-group');
  var head = cx.mk('summary', 'cr-tool-card-head');
  var icon = cx.mk('span', 'cr-tool-card-icon');
  var label = cx.mk('span', 'cr-tool-card-title');
  label.textContent = 'TOOL CALLS';
  var count = cx.mk('span', 'cr-tool-count');
  var badge = cx.mk('span', 'cr-tool-card-status');
  badge.setAttribute?.('aria-live', 'polite');
  var arrow = cx.mk('span', 'cr-tool-card-chevron');
  arrow.innerHTML = cx.I.chevron;
  for (var child of [icon, label, count, badge, arrow]) head.appendChild(child);
  el.appendChild(head);
  parent.appendChild(el);
  var group = { ctx, el, count, badge, icon, entries: [], live };
  el._toolGroup = group;
  el.addEventListener?.('toggle', onGroupToggle);
  return group;
}

function rememberUndo(entry, result, args) {
  if (!result?.checkpoint_id) return;
  var path = result.file_path || result.folder_path || args?.file_path || args?.folder_path || '';
  entry.undo = { id: result.checkpoint_id, path, label: String(result.message || path).slice(0, 180), session: entry.group.ctx.convId };
}

function addEntry(group, key, name, args, status, result, id) {
  var entry = {
    group, key, name, id, status, runId: group.ctx.S?.runId, live: group.live, running: gs.active(status),
    subtitle: String(tx.getToolSubtitle(name, args) || '').slice(0, 240),
    headerArgs: { background: Boolean(args?.background || args?.is_background || args?.isDaemon) },
    data: { args, result }
  };
  rememberUndo(entry, result, args);
  group.entries.push(entry);
  if (group.live) paint(group);
  return entry;
}

// Replay batches all calls between response boundaries before updating the header.
export function finishHistoryGroup(turn) {
  if (!turn.group) return;
  paint(turn.group);
  turn.group = null;
}

export function history(ctx, turn, parent, key, name, args, status, result, id, ref) {
  var group = turn.group;
  if (!group) group = turn.group = createGroup(ctx, parent, false);
  var entry = addEntry(group, key, name, args, status, result, id);
  entry.ref = ref;
  if (entry.running) group.el.open = true;
}

export function register(state, parent, card, args, result) {
  var ctx = state.toolContext;
  if (!ctx || state.isHistoryReplay || parent !== state.botBody) return;
  var group = state.currentToolGroup;
  if (!group || group.el.parentNode !== parent) {
    group = state.currentToolGroup = createGroup(ctx, parent, true);
  }
  var entry = addEntry(group, card.dataset.cardKey, card.dataset.toolName, args, card.dataset.status, result);
  attach(entry, card);
  if (entry.running && !group.el.open && !group.el.dataset.userClosed && group.entries.length > 1) showHeaders(group);
  if (card.parentNode !== group.el) group.el.appendChild(card);
  if (entry.running && !group.el.dataset.userClosed) {
    group.el.open = true;
    card.open = true;
  } else {
    card.open = false;
    bodies.release(card);
    if (!group.el.open) card.remove?.();
  }
}

export function sync(card, result) {
  var entry = card?._toolEntry;
  if (!entry || card._replaying || !entry.live) return;
  var group = entry.group;
  if (!entry.data && entry.archive) return;
  entry.status = card.dataset.status;
  entry.running = gs.active(entry.status);
  entry.id = card.dataset.toolCallId || entry.id;
  if (result) {
    entry.data.result = Object.assign({}, entry.data.result, result);
    if (result.args) entry.data.args = result.args;
    rememberUndo(entry, result, entry.data.args);
  }
  entry.subtitle = card.querySelector('.cr-tool-card-subtitle')?.textContent?.slice(0, 240) || entry.subtitle;
  if (!entry.running) entry.approval = false;
  paint(group);
  if (!entry.running && !card.dataset.userOpened) {
    card.open = false;
    bodies.release(card);
  }
  if (!entry.running && result?.diffSnapshot && card.open && group.el.open) {
    bodies.release(card);
    bodies.load(entry);
  }
  if (!group.el.open || card.dataset.userClosed) card.open = false;
  if (!group.el.dataset.userOpened && !hasOpenChild(group.entries)) group.el.open = false;
  if (entry.background && !entry.running) {
    entry.live = false;
    entry.background = false;
    if (!group.el.open) hideHeaders(group);
  }
}

function hasOpenChild(entries) {
  for (var entry of entries) {
    if (entry.running || entry.card?.dataset.userOpened) return true;
  }
  return false;
}

export function hasProjection(messages) {
  for (var row of messages || []) if (row?.toolProjection) return true;
  return false;
}

function indexCommitted(messages) {
  var calls = new Map();
  var results = new Map();
  for (var row of messages || []) {
    if (!row?.toolProjection) continue;
    if (row.role === 'tool') results.set(row.tool_call_id, row);
    for (var index = 0; index < (row.tool_calls?.length || 0); index++) {
      var id = row.tool_calls[index].id;
      calls.set(id, { row, index });
      results.delete(id);
    }
  }
  return { calls, results };
}

export function finish(ctx) {
  var committed = indexCommitted(ctx.conversation?.messages);
  var state = ctx.S;
  state.currentToolGroup = null;
  state.toolContext = null;
  state.settledTools = null;
  if (!ctx.msgList?.querySelectorAll) return;
  for (var el of ctx.msgList.querySelectorAll('.cr-tool-group')) {
    var group = el._toolGroup;
    if (!group || (!group.live && !el.dataset.runInspected)) continue;
    group.live = false;
    delete el.dataset.runInspected;
    delete el.dataset.userOpened;
    delete el.dataset.userClosed;
    el.open = false;
    for (var entry of group.entries) {
      if (!entry.live) continue;
      entry.id = entry.card?.dataset.toolCallId || entry.id;
      entry.approval = false;
      if (entry.running && entry.name === 'run_terminal' && entry.card?.dataset.terminalId && !ctx.isUserStopped) {
        entry.background = true;
        continue;
      }
      if (entry.running) entry.status = ctx.isUserStopped ? 'stopped' : 'interrupted';
      entry.running = false;
      entry.live = false;
      var call = committed.calls.get(entry.id);
      var result = committed.results.get(entry.id);
      if (entry.id && call && result && result.seq > call.row.seq && result.seq > state.toolStartSequence) {
        entry.ref = requests.reference(call.row, call.index, result);
        entry.archive = null;
        entry.data = {};
      } else if (entry.data) {
        entry.archive = new Blob([JSON.stringify(entry.data)]);
        entry.data = null;
      }
    }
    hideHeaders(group);
    paint(group);
  }
  if (state.runId && state.commitState === 'Saved') state._toolCalls = [];
  for (var registry of [state.toolCards, state.toolCallBlocks, state._terminalCards]) {
    for (var key of Object.keys(registry || {})) {
      if (registry[key]?._toolEntry === null) delete registry[key];
    }
  }
}
