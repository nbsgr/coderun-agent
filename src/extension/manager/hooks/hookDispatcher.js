// ==========================================
// DISPATCH APPROVED HOOKS WITHOUT REENTERING THE TOOL LOOP
// ==========================================
import * as vs from 'vscode';
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as mm from 'minimatch';
import * as hs from '../../repository/hooks/hookStore.js';
import * as he from './hookExecutor.js';
import * as th from '../../tools/shared/toolHelpers.js';
import * as hp from './hookProcess.js';
import * as wm from '../agent/workModes.js';

function matches(patterns, file) {
  for (var pattern of patterns) {
    if (mm.minimatch(file, pattern, { dot: true, nonegate: true, nobrace: true, noext: true })) return true;
  }
  return false;
}

export function configured(root) {
  return Boolean(root && vs.workspace?.isTrusted === true && fs.existsSync(pa.join(root, '.coderun', 'hooks.json')));
}

export async function dispatch(event, ctx) {
  var root = ctx.workspace;
  if (ctx.planning || wm.planning(ctx.sessionId) || !configured(root)) return;
  var hooks;
  try {
    hooks = hs.read(root);
  } catch (error) {
    await he.report(ctx, { event, name: 'Hook configuration', status: 'invalid', output: error.message });
    return;
  }
  var file = ctx.file ? pa.relative(root, ctx.file).split(pa.sep).join('/') : '';
  for (var hook of hooks) {
    if (hook.event !== event || !hook.enabled || hs.paused(ctx.rootSessionId || ctx.sessionId, hook.id)) continue;
    if (hp.stopped(ctx)) return;
    if (hook.include.length && !matches(hook.include, file) || matches(hook.exclude, file)) continue;
    if (!file && /\$\{(file|fileDir|fileName|relativeFile|extension)\}/.test(JSON.stringify(hook.args))) continue;
    if (!hs.approved(root, hook)) {
      await he.report(ctx, { event, hookId: hook.id, name: hook.name, status: 'approval required' });
      continue;
    }
    var result = await he.run(hook, ctx);
    if (result.status === 'passed' || result.status === 'skipped' || hp.stopped(ctx)) continue;
    if (hook.onFailure === 'retry') {
      result = await he.run(hook, ctx);
      if (hp.stopped(ctx)) return;
      if (result.status === 'skipped') continue;
    }
    if (result.status === 'passed' || ['ignore', 'warn'].includes(hook.onFailure)) continue;
    var detail = hook.name + ' (' + result.status + ') ' + result.output;
    if (hook.onFailure === 'ask' && await vs.window.showWarningMessage('Hook failed', { modal: true, detail }, 'Continue') === 'Continue') continue;
    var error = new Error('[HOOK] ' + detail);
    error.hookBlocked = true;
    throw error;
  }
}

export async function terminal(event, ctx) {
  try {
    await dispatch(event, ctx);
  } catch (error) {
    console.warn('[HOOK] Terminal event failed', event, error.message);
  }
}

export async function finish(ctx, child) {
  if (!ctx) return;
  if (child) return terminal('afterSubagentFinish', ctx);
  await dispatch('beforeAgentFinish', ctx);
  if (hp.stopped(ctx)) return;
  await terminal('afterAgentFinish', ctx);
  await terminal('afterActFinish', ctx);
}

export async function* around(name, args, context, invoke) {
  var ctx = { ...context, toolName: name };
  var fileEvent = '';
  var completed;
  var committed = false;
  try {
    if (args.file_path) {
      try {
        // Match the file tool's canonical target, including home and sandbox syntax.
        var target = th.resolveToolPath(ctx.workspace, args.file_path);
        ctx.file = he.filePath(ctx.workspace, target);
      } catch {
        ctx.file = '';
      }
    }
    if (ctx.file && ['write_file', 'patch_file', 'edit_file', 'delete_file'].includes(name)) {
      fileEvent = name === 'delete_file' ? 'FileDelete' : fs.existsSync(ctx.file) ? 'FileEdit' : 'FileCreate';
    }
    await dispatch('beforeToolCall', ctx);
    if (fileEvent) await dispatch('before' + fileEvent, ctx);
    if (hp.stopped(ctx)) throw new Error('Cancelled before tool execution.');
    for await (var event of invoke()) {
      if (['tool_result', 'result', 'error'].includes(event.type)) {
        completed = event;
        committed = event.type !== 'error' && event.success !== false && !event.denied && !event.cancelled &&
          !['denied', 'failed', 'timeout', 'cancelled', 'stopped'].includes(event.outcomeStatus);
        if (committed && fileEvent) await dispatch('after' + fileEvent, ctx);
        await dispatch(committed ? 'afterToolCall' : 'onToolError', ctx);
      }
      yield event;
    }
  } catch (error) {
    if (!error.hookBlocked) {
      if (!completed && !hp.stopped(ctx)) await terminal('onToolError', ctx);
      throw error;
    }
    yield { ...completed, type: 'tool_result', tool: name, success: false, denied: !committed,
      outcomeStatus: committed ? 'failed' : 'denied', toolCompleted: committed,
      message: (committed ? 'Tool already completed. Do not repeat it. ' : '') + error.message };
  }
}
