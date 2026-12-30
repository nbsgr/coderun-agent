// ==========================================
// SHARED HOOK MANAGEMENT FOR CHAT AND DASHBOARD
// ==========================================
import * as vs from 'vscode';
import * as cr from 'node:crypto';
import * as hs from '../../repository/hooks/hookStore.js';
import * as hv from './hookValidator.js';
import * as he from './hookExecutor.js';
import * as hp from './hookProcess.js';
import * as wm from '../agent/workModes.js';

export var inspection = ['list_hooks', 'list_hook_events', 'get_hook_logs'];
export var actions = ['create_hook', 'update_hook', 'delete_hook', 'enable_hook', 'disable_hook', 'test_hook'];

async function confirm(title, root, details, label, ctx) {
  var detail = root + '\n' + JSON.stringify(details, null, 2);
  if (detail.length > 12000) throw new Error('Hook proposal too large to review.');
  if (hp.stopped(ctx)) throw new Error('Hook action cancelled.');
  var accepted = ctx.reviewHook
    ? await ctx.reviewHook({ action: label, notice: title, workspace: root, definition: structuredClone(details) })
    : await hp.untilStopped(ctx, vs.window.showWarningMessage(title, { modal: true, detail }, label)) === label;
  if (!accepted || hp.stopped(ctx) || !vs.workspace.isTrusted || wm.planning(ctx.sessionId)) throw new Error('Hook action cancelled.');
}

export async function manage(name, args, ctx) {
  var root = ctx.workspace;
  if (name === 'list_hook_events') return { executable: hv.events, internalOnly: hv.internal, variables: hv.variables, policies: hv.policies };
  if (name === 'get_hook_logs') return hs.logs(root, args);
  var hooks = hs.read(root);
  if (name === 'list_hooks') {
    var rows = [];
    for (var hook of hooks) rows.push({ ...hook, approved: hs.approved(root, hook), paused: hs.paused(ctx.rootSessionId || ctx.sessionId, hook.id) });
    return rows;
  }
  if (!actions.includes(name) || !vs.workspace.isTrusted || ctx.agentType === 'subagent' || wm.planning(ctx.sessionId)) throw new Error('Manage hooks from the main agent in Act in a trusted workspace.');
  var expected = JSON.stringify(hooks);
  var index = -1;
  for (var i = 0; i < hooks.length; i++) if (hooks[i].id === args.hookId) index = i;
  var old = hooks[index];
  if (!old && name !== 'create_hook') throw new Error('Hook not found. Use list_hooks.');
  if (name === 'update_hook' && (!args.changes || typeof args.changes !== 'object' || Array.isArray(args.changes) || !Object.keys(args.changes).length)) throw new Error('Specify the hook fields to change.');
  if (name === 'disable_hook' && args.duration !== undefined && !['persistent', 'current_task'].includes(args.duration)) throw new Error('Invalid pause duration.');
  if (name === 'test_hook') {
    var test = { ...ctx, file: he.filePath(root, args.file), toolName: 'test_hook' };
    if (!test.file && /\$\{(file|fileName|fileDir|extension|relativeFile)\}/.test(JSON.stringify(old.args))) throw new Error('Select a workspace file to test this hook.');
    var preview = { command: old.command, args: hp.resolveArgs(old, test), timeoutMs: old.timeoutMs };
    if (args.dryRun !== false) return preview;
    await confirm('Run this hook once? It can change files and run project code.', root, preview, 'Run once', ctx);
    return he.run(old, test, preview);
  }
  if (name === 'disable_hook' && args.duration === 'current_task') {
    await confirm('Pause this project hook for this task?', root, old, 'Pause', ctx);
    hs.suspend(ctx.sessionId, old.id);
    return { paused: old.id };
  }
  var next;
  if (name === 'create_hook') {
    next = hv.validate({ ...args, id: 'hook_' + cr.randomUUID() });
    hooks.push(next);
  } else if (name === 'delete_hook') {
    hooks.splice(index, 1);
  } else {
    var changes = name === 'update_hook' ? args.changes : { enabled: name === 'enable_hook' };
    next = hv.validate({ ...old, ...changes, id: old.id });
    hooks[index] = next;
  }
  if (next?.enabled && (next.include.length || next.exclude.length) && !/File|Tool/.test(next.event)) throw new Error('File filters require file or tool events.');
  var label = next?.enabled ? 'Approve and enable' : next ? 'Save disabled' : 'Delete hook';
  await confirm('Review project automation. Enabled commands can run automatically in future Act tasks.', root,
    { previous: old, proposed: next }, label, ctx);
  hs.write(root, hooks, expected);
  await hs.approve(root, next, old);
  return next || { deleted: old.id };
}
