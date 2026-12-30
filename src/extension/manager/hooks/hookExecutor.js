// ==========================================
// TRUST, APPROVAL AND EXECUTION EVIDENCE
// ==========================================
import * as cr from 'node:crypto';
import * as vs from 'vscode';
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as hs from '../../repository/hooks/hookStore.js';
import * as hp from './hookProcess.js';
import * as hq from './hookQueue.js';
import * as et from '../../execution/executionTrace.js';
import * as cm from '../../tools/checkpointManager.js';
import * as wm from '../agent/workModes.js';

export function filePath(root, input) {
  if (!input) return '';
  var file = pa.resolve(root, input);
  var relative = pa.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith('..' + pa.sep) || pa.isAbsolute(relative)) throw new Error('Hooks require workspace files.');
  var path = root;
  for (var part of relative.split(pa.sep)) {
    path = pa.join(path, part);
    if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Hook file paths cannot follow links.');
  }
  return file;
}

export async function report(ctx, item) {
  var row = { ...item, root: ctx.workspace, sessionId: ctx.sessionId, timestamp: new Date().toISOString() };
  try {
    et.recordEvent(ctx.sessionId, 'hook', row);
  } catch (error) {
    console.warn('[HOOK] Trace unavailable:', error.message);
  }
  try {
    ctx.sendEvent?.({ type: 'hook_status', sessionId: ctx.sessionId, rootSessionId: ctx.rootSessionId || ctx.sessionId, hook: row });
  } catch (error) {
    console.warn('[HOOK] Progress unavailable:', error.message);
  }
  if (item.status !== 'running' && item.status !== 'queued') {
    try {
      await hs.log(row);
    } catch (error) {
      console.warn('[HOOK] Could not save run log:', error.message);
    }
  }
}

export async function run(hook, ctx, preview) {
  var manual = Boolean(preview);
  if (vs.workspace.isTrusted !== true || wm.planning(ctx.sessionId)) throw new Error('Hooks require Act in a trusted workspace.');
  if (!manual && !hs.approved(ctx.workspace, hook)) throw new Error('Hook has not been approved.');
  // Dynamic arguments must match what the user reviewed.
  var args = manual ? preview.args : hp.resolveArgs(hook, ctx);
  var item = { executionId: cr.randomUUID(), hookId: hook.id, name: hook.name, event: hook.event, status: 'running',
    agentName: ctx.agentName, target: ctx.file ? pa.relative(ctx.workspace, ctx.file) : ctx.toolName };
  if (ctx.retryOf) item.retryOf = ctx.retryOf;
  var release;
  if (ctx.file && !hp.stopped(ctx)) {
    await report(ctx, { ...item, status: 'queued' });
    release = await hq.acquire(ctx);
  }
  try {
    if (hp.stopped(ctx) || (ctx.file && !release)) {
      var cancelled = { ...item, status: 'cancelled', durationMs: 0 };
      await report(ctx, cancelled);
      return cancelled;
    }
    return await execute(hook, ctx, item, manual, args);
  } finally {
    release?.();
  }
}

async function execute(hook, ctx, item, manual, args) {
  var start = Date.now();
  await report(ctx, item);
  var cp;
  var result;
  try {
    if (ctx.file) filePath(ctx.workspace, ctx.file);
    if (ctx.file && fs.existsSync(ctx.file) && fs.statSync(ctx.file).isFile()) {
      cp = await cm.createCheckpoint(ctx.file, ctx.workspace, ctx.sessionId, 'Hook: ' + hook.name, ctx.agentId);
      if (!cp) throw new Error('Could not checkpoint hook target.');
    }
    if (vs.workspace.isTrusted !== true || wm.planning(ctx.sessionId)) throw new Error('Workspace trust or workflow changed.');
    if (manual && !hs.unchanged(ctx.workspace, hook)) throw new Error('Hook changed during review. Preview the new version before running.');
    if (ctx.file) filePath(ctx.workspace, ctx.file);
    if (!manual && (!hs.current(ctx.workspace, hook) || hs.paused(ctx.rootSessionId || ctx.sessionId, hook.id))) {
      if (cp) cm.deleteCheckpoint(cp);
      var skipped = { ...item, status: 'skipped', output: 'Hook changed or paused before execution.' };
      await report(ctx, skipped);
      return skipped;
    }
    result = await hp.execute(hook, ctx, args);
    if (cp && await cm.finishHookCheckpoint(cp, filePath(ctx.workspace, ctx.file))) {
      item.checkpointId = String(cp);
      item.filePath = cp.filePath;
    }
  } catch (error) {
    if (cp) cm.deleteCheckpoint(cp);
    result = { status: hp.stopped(ctx) ? 'cancelled' : 'failed', output: error.message };
  }
  var row = { ...item, ...result, durationMs: Date.now() - start };
  await report(ctx, row);
  return row;
}
