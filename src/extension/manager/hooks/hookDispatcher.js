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
    // Support a single extension list without general recursive brace expansion.
    var extensions = /\.\{([\w-]+(?:,[\w-]+)+)\}$/.exec(pattern);
    var options = { dot: true, nonegate: true, nobrace: true, noext: true };
    if (extensions) {
      var suffix = pa.extname(file).slice(1);
      if (!extensions[1].split(',').includes(suffix)) continue;
      pattern = pattern.slice(0, extensions.index) + '.' + suffix;
    }
    if (mm.minimatch(file, pattern, options)) return true;
  }
  return false;
}

export function configured(root) {
  return Boolean(root && vs.workspace?.isTrusted === true && fs.existsSync(pa.join(root, '.coderun', 'hooks.json')));
}

export async function dispatch(event, ctx) {
  var root = ctx.workspace;
  if (hp.stopped(ctx) || ctx.planning || wm.planning(ctx.sessionId) || !configured(root)) return;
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
    if (hook.include.length && (!file || !matches(hook.include, file)) || matches(hook.exclude, file)) continue;
    if (!file && /\$\{(file|fileDir|fileName|relativeFile|extension)\}/.test(JSON.stringify(hook.args))) continue;
    if (!hs.approved(root, hook)) {
      await he.report(ctx, { event, hookId: hook.id, name: hook.name, status: 'approval required' });
      continue;
    }
    var result = await he.run(hook, ctx);
    if (hp.stopped(ctx) || result.status === 'cancelled') return;
    if (result.status === 'passed' || result.status === 'skipped') continue;
    if (hook.onFailure === 'retry' && event !== 'onAgentCancel') {
      if (!hs.current(root, hook) || hs.paused(ctx.rootSessionId || ctx.sessionId, hook.id)) continue;
      result = await he.run(hook, { ...ctx, retryOf: result.executionId });
      if (hp.stopped(ctx)) return;
      if (result.status === 'skipped') continue;
    }
    if (result.status === 'passed' || ['ignore', 'warn'].includes(hook.onFailure)) continue;
    var detail = hook.name + ' (' + result.status + (result.code != null ? ', exit ' + result.code : '') + ') ' + result.output;
    if (hook.onFailure === 'ask' && event !== 'onAgentCancel') {
      var question = vs.window.showWarningMessage('Hook failed', { modal: true, detail }, 'Continue');
      var answer = await hp.untilStopped(ctx, question);
      if (hp.stopped(ctx)) return;
      if (answer === 'Continue') continue;
    }
    var error = new Error('[HOOK] ' + detail);
    error.hookBlocked = true;
    throw error;
  }
}

// Bound all cleanup hooks together after the original run was aborted.
export async function cancel(ctx) {
  var controller = new AbortController();
  function expire() { controller.abort(); }
  var timer = setTimeout(expire, 5000);
  try {
    await terminal('onAgentCancel', { ...ctx, signal: controller.signal });
  } finally {
    clearTimeout(timer);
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
        committed = event.type !== 'error' && event.success !== false && !event.denied && !event.cancelled && !event.stopped && !event.rejected &&
          !['denied', 'failed', 'error', 'timeout', 'cancelled', 'stopped', 'rejected'].includes(event.outcomeStatus || event.status);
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
      outcomeStatus: committed ? 'failed' : 'denied', toolCompleted: committed, hookBlocked: true,
      message: (committed ? 'Tool already completed. Do not repeat it. ' : '') + error.message };
  }
}
