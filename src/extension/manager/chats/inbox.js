import * as cr from 'node:crypto';

var runs = new Map();
var writes = new Map();

function key(id) { return 'coderun.inbox.' + id; }

function serialize(id, action) {
  var previous = writes.get(id) || Promise.resolve();
  var next = previous.then(action, action);
  writes.set(id, next);
  function release() { if (writes.get(id) === next) writes.delete(id); }
  next.then(release, release);
  return next;
}

export async function clear(context, id) {
  var state = context.workspaceState;
  if (!state?.update) return;
  if (!id) {
    var prefix = key('');
    var ids = new Set([...runs.keys(), ...writes.keys()]);
    for (var name of state.keys?.() || []) if (name.startsWith(prefix) && name.length > prefix.length) ids.add(name.slice(prefix.length));
    for (var entry of ids) await clear(context, entry);
    return;
  }
  async function discard() {
    runs.delete(id);
    if (state.get?.(key(id)) !== undefined) await state.update(key(id), undefined);
  }
  await serialize(id, discard);
}

export function open(id, runId, context, webview, activeEntry, text, recordSteering) {
  var chain = runId;
  if (activeEntry) {
    function matches(row) { return row.id === activeEntry && row.text.trim() === text?.trim(); }
    var entry = context.workspaceState.get(key(id), []).find(matches);
    if (!entry) throw new Error('Queued entry changed or already completed. Review the queue before retrying.');
    chain = entry.chain || entry.runId;
  }
  runs.set(id, { runId, context, webview, activeEntry, chain, recordSteering, delivered: new Map() });
  if (activeEntry) publish(webview, id, context.workspaceState.get(key(id), []));
}

function publish(view, id, rows, extra) {
  var run = runs.get(id);
  function visible(row) { return row.id !== run.activeEntry && !run.delivered.has(row.id); }
  if (run) rows = rows.filter(visible);
  view.postMessage({ type: 'inboxState', conversationId: id, rows, ...extra });
}

async function persist(state, id, rows) {
  await state.update(key(id), rows.length ? rows : undefined);
}

// Opening reserves a queued prompt. Only retire it once the host accepts it.
export async function accept(id, runId) {
  async function consume() {
    var run = runs.get(id);
    if (!run || run.runId !== runId || !run.activeEntry || run.accepted) return;
    var state = run.context.workspaceState;
    function other(row) { return row.id !== run.activeEntry; }
    var rows = state.get(key(id), []).filter(other);
    run.accepted = true;
    await persist(state, id, rows);
    publish(run.webview, id, rows);
  }
  return serialize(id, consume);
}

export async function route(ctx, loadConversation) {
  var msg = ctx.message;
  var id = msg.conversationId;
  if (!id || typeof id !== 'string' || !ctx.context.workspaceState) return;
  async function change() {
    var state = ctx.context.workspaceState;
    var rows = state.get(key(id), []).slice();
    var run = runs.get(id);
    // A crash can leave a journaled user message in workspace state. Match by
    // identity, never by text: the same instruction may be queued twice.
    if (!run && rows.length && loadConversation && (msg.action === 'list' || msg.action === 'resume')) {
      var conversation = await loadConversation(ctx.context, id);
      var delivered = new Set();
      for (var message of conversation?.messages || []) {
        if (message.role === 'user' && message.msgId) delivered.add(message.msgId);
      }
      function unsent(row) { return !delivered.has(row.id); }
      var pendingRows = rows.filter(unsent);
      if (pendingRows.length !== rows.length) await persist(state, id, pendingRows);
      rows = pendingRows;
      run = runs.get(id);
    }
    function matches(entry) { return entry.id === msg.id; }
    var index = rows.findIndex(matches);
    if (msg.action === 'steer' || msg.action === 'queue') {
      if (!msg.text?.trim() || !run || msg.runId !== run.runId || run.webview !== ctx.webview) throw new Error('This run has ended. Send your draft as a new turn.');
      rows.push({ id: cr.randomUUID(), kind: msg.action, text: msg.text, modelRole: msg.modelRole, runId: run.runId, chain: run.chain });
    } else if (msg.action === 'send') {
      if (!run || run.runId !== msg.runId || run.webview !== ctx.webview) throw new Error('This run has ended. Review the queue before sending.');
      var row = rows[index];
      if (!row || row.text !== msg.text || run.activeEntry === row.id || run.delivered.has(row.id)) return publish(ctx.webview, id, rows);
      rows[index] = { ...row, kind: 'steer', runId: run.runId, chain: run.chain };
    } else if (msg.action === 'resume') {
      if (!run && index >= 0) return publish(ctx.webview, id, rows, { next: rows[index] });
    } else if (index >= 0 && run?.activeEntry !== msg.id && !run?.delivered.has(msg.id)) {
      if (msg.action === 'remove') rows.splice(index, 1);
      if (msg.action === 'edit' && msg.text?.trim()) rows[index] = { ...rows[index], text: msg.text, modelRole: undefined };
      if (msg.action === 'up' && index > 0) rows.splice(index - 1, 0, rows.splice(index, 1)[0]);
    }
    if (msg.action !== 'list') await persist(state, id, rows);
    publish(ctx.webview, id, rows, { acknowledged: msg.request });
  }
  try { await serialize(id, change); }
  catch (error) { ctx.webview.postMessage({ type: 'inboxState', conversationId: id, request: msg.request, error: error.message }); }
}

export async function take(id, childSeen) {
  if (!runs.has(id)) return [];
  async function drain() {
    var run = runs.get(id);
    var result = [];
    if (!run) return result;
    var state = run.context.workspaceState;
    var rows = state?.get?.(key(id), []) || [];
    // A child may see a correction before or after its parent consumes it.
    if (childSeen) {
      for (var delivered of run.delivered.values()) {
        if (!childSeen.has(delivered.id)) result.push(delivered);
      }
    }
    var keep = [];
    for (var row of rows) {
      if (run.delivered.has(row.id)) continue;
      if (row.kind !== 'steer' || row.runId !== run.runId || row.id === run.activeEntry) keep.push(row);
      else if (!childSeen?.has(row.id)) result.push(row);
    }
    if (childSeen) {
      for (var entry of result) childSeen.add(entry.id);
    } else if (result.length) {
      await run.recordSteering?.(result);
      for (var entry of result) run.delivered.set(entry.id, entry);
      await persist(state, id, keep);
      publish(run.webview, id, keep);
    }
    return result;
  }
  return serialize(id, drain);
}

export async function pendingAfterWrites(id, childSeen) {
  function check() { return pending(id, childSeen); }
  return writes.has(id) ? serialize(id, check) : check();
}

export function pending(id, childSeen) {
  var run = runs.get(id);
  if (!run) return false;
  if (childSeen) {
    for (var delivered of run.delivered.keys()) if (!childSeen.has(delivered)) return true;
  }
  for (var row of run.context.workspaceState?.get?.(key(id), []) || []) {
    if (row.kind === 'steer' && row.runId === run.runId && row.id !== run.activeEntry && !run.delivered.has(row.id) && !childSeen?.has(row.id)) return true;
  }
  return false;
}

export async function close(id, runId, success) {
  async function settle() {
    var run = runs.get(id);
    if (!run || run.runId !== runId) return;
    var state = run.context.workspaceState;
    var rows = state?.get?.(key(id), []) || [];
    var keep = [];
    for (var row of rows) {
      if (run.delivered.has(row.id) || run.accepted && row.id === run.activeEntry) continue;
      // A send accepted during final commit still needs a turn.
      if (row.kind === 'steer' && row.runId === runId) row = { ...row, kind: 'queue' };
      keep.push(row);
    }
    try {
      if (rows.length) await persist(state, id, keep);
    } finally {
      if (runs.get(id) === run) runs.delete(id);
    }
    if (!rows.length && !run.activeEntry && !run.delivered.size) return;
    var next = success && keep[0]?.kind === 'queue' && (keep[0].chain || keep[0].runId) === run.chain ? keep[0] : null;
    publish(run.webview, id, keep, { next });
  }
  return serialize(id, settle);
}
