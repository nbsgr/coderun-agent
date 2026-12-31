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

export function open(id, runId, context, webview, activeEntry, text) {
  var chain = runId;
  if (activeEntry) {
    function matches(row) { return row.id === activeEntry && row.text.trim() === text?.trim(); }
    var entry = context.workspaceState.get(key(id), []).find(matches);
    if (!entry) throw new Error('Queued entry changed or already completed. Review the queue before retrying.');
    chain = entry.chain || entry.runId;
  }
  runs.set(id, { runId, context, webview, activeEntry, chain, delivered: new Set() });
}

function publish(view, id, rows, extra) {
  view.postMessage({ type: 'inboxState', conversationId: id, rows, ...extra });
}

export async function route(ctx) {
  var msg = ctx.message;
  var id = msg.conversationId;
  if (!id || typeof id !== 'string' || !ctx.context.workspaceState) return;
  async function change() {
    var state = ctx.context.workspaceState;
    var rows = state.get(key(id), []).slice();
    var run = runs.get(id);
    function matches(entry) { return entry.id === msg.id; }
    var index = rows.findIndex(matches);
    if (msg.action === 'steer' || msg.action === 'queue') {
      if (!msg.text?.trim() || !run || msg.runId !== run.runId || run.webview !== ctx.webview) throw new Error('This run has ended. Send your draft as a new turn.');
      rows.push({ id: cr.randomUUID(), kind: msg.action, text: msg.text, modelRole: msg.modelRole, runId: run.runId, chain: run.chain });
    } else if (msg.action === 'resume') {
      if (!run && index >= 0) return publish(ctx.webview, id, rows, { next: rows[index] });
    } else if (index >= 0 && run?.activeEntry !== msg.id && !run?.delivered.has(msg.id)) {
      if (msg.action === 'remove') rows.splice(index, 1);
      if (msg.action === 'edit' && msg.text?.trim()) rows[index] = { ...rows[index], text: msg.text, modelRole: undefined };
      if (msg.action === 'up' && index > 0) rows.splice(index - 1, 0, rows.splice(index, 1)[0]);
    }
    if (msg.action !== 'list') await state.update(key(id), rows.length ? rows : undefined);
    publish(ctx.webview, id, rows, { acknowledged: msg.request });
  }
  try { await serialize(id, change); }
  catch (error) { ctx.webview.postMessage({ type: 'inboxState', conversationId: id, request: msg.request, error: error.message }); }
}

export async function take(id, childSeen) {
  if (!runs.has(id)) return [];
  function drain() {
    var run = runs.get(id);
    var result = [];
    if (!run) return result;
    for (var row of run.context.workspaceState?.get?.(key(id), []) || []) {
      if (row.kind !== 'steer' || row.runId !== run.runId || (childSeen || run.delivered).has(row.id)) continue;
      result.push(row);
      (childSeen || run.delivered).add(row.id);
    }
    return result;
  }
  return serialize(id, drain);
}

export function pending(id, childSeen) {
  var run = runs.get(id);
  if (!run) return false;
  for (var row of run.context.workspaceState?.get?.(key(id), []) || []) {
    if (row.kind === 'steer' && row.runId === run.runId && !(childSeen || run.delivered).has(row.id)) return true;
  }
  return false;
}

export async function close(id, runId, success, consumed) {
  async function settle() {
    var run = runs.get(id);
    if (!run || run.runId !== runId) return;
    runs.delete(id);
    var state = run.context.workspaceState;
    var rows = state?.get?.(key(id), []) || [];
    if (!rows.length) return;
    var keep = [];
    for (var row of rows) {
      if (success && (run.delivered.has(row.id) || row.id === consumed && run.activeEntry === consumed)) continue;
      keep.push(row);
    }
    await state.update(key(id), keep.length ? keep : undefined);
    var next = success && keep[0]?.kind === 'queue' && (keep[0].chain || keep[0].runId) === run.chain ? keep[0] : null;
    publish(run.webview, id, keep, { next });
  }
  return serialize(id, settle);
}
