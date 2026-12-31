import * as mi from '../../src/extension/tools/mcp/installMcpPackage.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as mn from '../../src/UI/manager/models/chatModelNotice.js';
import * as he from '../../src/extension/manager/hooks/hookExecutor.js';
import * as al from '../../src/extension/manager/agent/runAgentLoop.js';
import * as cm from '../../src/extension/tools/checkpointManager.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as vs from 'vscode';
import * as wm from '../../src/extension/manager/agent/workModes.js';
import * as hm from '../../src/extension/manager/hooks/hookManager.js';
import * as hd from '../../src/extension/manager/hooks/hookDispatcher.js';
import * as hs from '../../src/extension/repository/hooks/hookStore.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as pm from '../../src/extension/tools/permissionModes.js';
import * as pc from '../../src/extension/controller/permissions/permissionController.js';

tl.registerAllTools();

function fixture(t) {
  var root = fs.mkdtempSync(pa.join(os.tmpdir(), 'cr-hooks-'));
  var previous = vs.workspace.isTrusted;
  vs.workspace.isTrusted = true;
  var memory = new Map();
  function get(key, fallback) { return memory.get(key) ?? fallback; }
  async function update(key, value) { memory.set(key, value); }
  var context = { workspaceState: { get, update } };
  var events = [];
  function sendEvent(event) { events.push(event); }
  var ctx = { sessionId: root, workspace: root, sendEvent, events, context };
  async function confirm(title, opts, label) {
    at.equal(opts.modal, true);
    if (ctx.review) await ctx.review(opts.detail);
    return ctx.reject ? undefined : label;
  }
  t.mock.method(vs.window, 'showWarningMessage', confirm);
  wm.initialize(context);
  hs.initialize(context);
  function cleanup() {
    vs.workspace.isTrusted = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
  t.after(cleanup);
  return ctx;
}

async function call(ctx, name, args) {
  var result;
  for await (var row of tr.execute(name, args || {}, ctx)) result = row;
  return result;
}

// Check every advertised tool without executing arbitrary project commands.
async function fullAccessCatalog(t) {
  var ctx = fixture(t);
  var parent = ctx.sessionId;
  var child = parent + '-child';
  at.ok(pm.setPermissionMode(parent, 'fullAccess'));
  var release = pm.reserveMode(parent, null, child);
  var args = { package_name: 'fixture', ecosystem: 'npm' };
  try {
    for (var id of [parent, child]) {
      at.match(pm.permissionPrompt(id), /Full Access/);
      var definitions = tr.getDefinitions({ agentType: id === child ? 'subagent' : 'root', modelModality: 'image' });
      at.ok(definitions.length > 30);
      for (var definition of definitions) {
        var name = definition.function.name;
        at.equal(pm.toolPolicy(id, name, {}, ctx.workspace), 'allow', name);
      }
    }
    at.equal(pm.toolPolicy(child, 'install_mcp_package', args, ctx.workspace), 'deny');
    // Only inspect the first action. No installer or network request runs.
    for (var scope of [undefined, 'global', 'isolated']) {
      var generator = mi.installMcpPackageTool({ ...args, scope }, ctx);
      var first = await generator.next();
      await generator.return();
      at.equal(first.value.type, 'action');
      at.ok(first.value.message.endsWith('(' + (scope || 'isolated') + ')'));
    }
    vs.workspace.isTrusted = false;
    at.equal(pm.permissionPrompt(parent), '');
    at.equal((await mi.installMcpPackageTool(args, ctx).next()).value.success, false);
  } finally {
    vs.workspace.isTrusted = true;
    release();
  }
  pm.setPermissionMode(parent, 'askFirst');
  at.equal(pm.permissionPrompt(parent), '');
  at.equal((await mi.installMcpPackageTool(args, ctx).next()).value.success, false);
}

ts.test('Full Access applies to the main and child catalogs and defaults missing MCP scope to isolated', fullAccessCatalog);

async function chatHookReview(t) {
  var ctx = fixture(t);
  var reviews = [];
  var accepted = true;
  function review(name, proposal) {
    reviews.push(proposal);
    return accepted;
  }
  async function run(name, args) {
    var tc = { id: 'hook-review-' + reviews.length, function: { name, arguments: JSON.stringify(args) } };
    return te.executeSingleToolCall(ctx.workspace, ctx.sessionId, 1, ctx.sendEvent, review, '', [], { config: {} }, tc, 0);
  }
  pm.ensurePermissionMode(ctx.sessionId);
  var created = await run('create_hook', { event: 'beforeAgentFinish', name: 'Validate', command: 'node', args: ['--version'] });
  at.ok(created.result.success, created.result.message);
  at.equal(reviews.length, 1);
  at.equal(reviews[0].definition.proposed.command, 'node');
  var hook = hs.read(ctx.workspace)[0];
  at.ok(hs.approved(ctx.workspace, hook));
  accepted = false;
  await run('update_hook', { hookId: hook.id, changes: { name: 'Rejected' } });
  at.equal(reviews.length, 2);
  at.equal(reviews[1].definition.previous.name, 'Validate');
  at.equal(hs.read(ctx.workspace)[0].name, 'Validate');
  for (var mode of ['autoRead', 'autoEdit']) {
    pm.setPermissionMode(ctx.sessionId, mode);
    accepted = true;
    var before = reviews.length;
    var change = await run('update_hook', { hookId: hook.id, changes: { name: mode } });
    at.ok(change.result.success);
    at.equal(reviews.length, before + 1);
    at.equal(reviews.at(-1).definition.proposed.name, mode);
  }
  pm.setPermissionMode(ctx.sessionId, 'fullAccess');
  accepted = false;
  var count = reviews.length;
  for (var [name, args] of [
    ['list_hook_events', {}], ['list_hooks', {}], ['get_hook_logs', {}],
    ['update_hook', { hookId: hook.id, changes: { name: 'Automatic' } }],
    ['test_hook', { hookId: hook.id }], ['test_hook', { hookId: hook.id, dryRun: false }],
    ['disable_hook', { hookId: hook.id, duration: 'current_task' }],
    ['disable_hook', { hookId: hook.id }], ['enable_hook', { hookId: hook.id }],
    ['delete_hook', { hookId: hook.id }],
    ['create_hook', { event: 'beforeAgentFinish', name: 'New hook', command: 'node', args: ['--version'] }]
  ]) {
    var action = await run(name, args);
    at.ok(action.result.success, name + ' ' + action.result.message);
    at.equal(reviews.length, count, name);
  }
  var saved = hs.read(ctx.workspace);
  at.equal(saved.length, 1);
  at.equal(saved[0].name, 'New hook');
  at.ok(hs.approved(ctx.workspace, saved[0]));
  at.equal(vs.window.showWarningMessage.mock.callCount(), 0);
}

ts.test('Hook management reviews the exact proposal once in chat', chatHookReview);

async function workflows(t) {
  var ctx = fixture(t);
  var id = ctx.sessionId;
  var child = id + '-child';
  var other = id + '-stopped';
  wm.change(other, 'plan');
  wm.draft(other, 'Retain the original approval');
  wm.change(other, 'act', 1);
  at.equal(wm.begin(other, 2), false);
  at.equal(wm.begin(other, 1), true);
  at.equal(wm.begin(other, undefined, true), true);
  at.equal(wm.pendingPlan(other).revision, 1);
  wm.initialize(ctx.context);
  at.ok(wm.pendingPlan(other));
  at.equal(wm.begin(other), true);
  at.equal(wm.complete(other), undefined);
  at.doesNotMatch(wm.prompt(other), /Retain the original/);
  wm.change(other, 'plan');
  wm.draft(other, 'Independent task');
  at.equal(wm.state(other).revision, 2);
  at.equal(wm.change(other, 'act', 1), false);
  at.equal(wm.state(id).workMode, 'act');
  wm.change(id, 'plan');
  wm.draft(id, 'first');
  wm.draft(id, 'second');
  at.doesNotMatch(wm.prompt(id), /second/);
  at.match(wm.prompt(id, true), /second/);
  wm.initialize(ctx.context);
  at.equal(wm.change(id, 'act', 1), false);
  for (var mode of ['askFirst', 'autoRead', 'autoEdit', 'fullAccess']) {
    pm.setPermissionMode(id, mode);
    var release = pm.reserveMode(id);
    var detach = pm.reserveMode(id, null, child);
    release();
    pc.handlePermissionMode({ conversationId: id, workMode: 'act' });
    at.equal(wm.planning(child), true);
    for (var sid of [id, child]) {
      at.equal(pm.toolPolicy(sid, 'ask_user', {}), 'allow');
      at.equal(pm.toolPolicy(sid, 'list_hook_events', {}), 'allow');
      at.equal(pm.toolPolicy(sid, 'list_hooks', {}), mode === 'askFirst' ? 'ask' : 'allow');
      at.equal(pm.toolPolicy(sid, 'read_file', { file_path: 'a.js' }, ctx.workspace), mode === 'askFirst' ? 'ask' : 'allow');
      for (var blocked of ['write_file','run_terminal','terminal_input','generate_image','test_hook','create_hook','disable_hook','sandbox']) {
        at.equal(pm.toolPolicy(sid, blocked, {}), 'deny');
      }
      at.equal(pm.toolPolicy(sid, 'web_request', { method: 'POST', url: 'https://example.org' }), 'deny');
      var visible = pm.visibleTools(sid, tr.getDefinitions());
      for (var definition of visible) at.ok(!['write_file','test_hook','run_terminal'].includes(definition.function.name));
    }
    at.equal((await call(ctx, 'write_file', { file_path: 'a.js', content: 'bad' })).success, false);
    at.equal(fs.existsSync(pa.join(id, 'a.js')), false);
    detach();
  }
  at.equal(wm.change(id, 'act', 2), true);
  at.match(wm.prompt(id), /second/);
  wm.complete(id);
  at.doesNotMatch(wm.prompt(id), /second/);
  at.equal(pm.toolPolicy(id, 'write_file', {}), 'allow');
  at.equal((await call({ ...ctx, agentType: 'subagent' }, 'delete_hook', { hookId: 'x' })).success, false);
}

async function lifecycle(t) {
  var ctx = fixture(t);
  var args = { name: 'check', event: 'beforeAgentFinish', command: process.execPath,
    args: ['-e', 'console.log("hello")'], onFailure: 'block' };
  ctx.reject = true;
  at.equal((await call(ctx, 'create_hook', args)).success, false);
  at.deepEqual(hs.read(ctx.workspace), []);
  ctx.reject = false;
  var created = await call(ctx, 'create_hook', args);
  at.equal(created.success, true, created.message);
  var id = JSON.parse(created.content).id;
  var ref = { hookId: id };
  hs.initialize(ctx.context);
  at.equal(JSON.parse((await call(ctx, 'list_hooks')).content)[0].approved, true);
  at.ok(JSON.parse((await call(ctx, 'list_hook_events')).content).executable.includes(args.event));
  await hd.dispatch(args.event, ctx);
  var logs = JSON.parse((await call(ctx, 'get_hook_logs')).content);
  at.match(logs[0].output, /hello/);
  wm.change(ctx.sessionId, 'plan');
  await hd.dispatch(args.event, ctx);
  wm.change(ctx.sessionId, 'act');
  at.equal(hs.logs(ctx.workspace).length, 1);
  await call(ctx, 'disable_hook', ref);
  at.equal(hs.read(ctx.workspace)[0].enabled, false);
  await call(ctx, 'enable_hook', ref);
  await call(ctx, 'update_hook', { ...ref, changes: { args: ['-e', 'process.exit(1)'] } });
  await at.rejects(hd.dispatch(args.event, ctx), /check/);
  var preview = await call(ctx, 'test_hook', { ...ref, dryRun: true });
  at.equal(JSON.parse(preview.content).command, process.execPath);
  at.equal((await call(ctx, 'test_hook', { ...ref, dryRun: false })).success, false);
  var hooks = hs.read(ctx.workspace);
  var previous = JSON.stringify(hooks);
  hooks[0].command = 'changed';
  hs.write(ctx.workspace, hooks, previous);
  await hd.dispatch(args.event, ctx);
  at.equal(hs.logs(ctx.workspace)[0].status, 'approval required');
  await call(ctx, 'delete_hook', ref);
  at.deepEqual(hs.read(ctx.workspace), []);
}

async function files(t) {
  var ctx = fixture(t);
  var source = pa.join(ctx.workspace, 'with spaces.js');
  fs.writeFileSync(source, 'before');
  var hook = await hm.manage('create_hook', { name: 'format', command: process.execPath, event: 'afterFileEdit',
    args: ['-e', 'require("fs").appendFileSync(process.argv[1], " formatted")', '${file}'],
    include: ['**/*.{js,jsx,ts,tsx,css,scss,html,md,yml,yaml}'], exclude: ['vendor/**'] }, ctx);
  await hd.dispatch(hook.event, { ...ctx, file: pa.join(ctx.workspace, 'skip.txt') });
  await hd.dispatch(hook.event, { ...ctx, file: pa.join(ctx.workspace, 'vendor', 'other.js') });
  at.equal(ctx.events.length, 0);
  async function* invoke() {
    fs.writeFileSync(source, 'after');
    yield { type: 'tool_result', success: true };
  }
  var results = [];
  for await (var row of hd.around('edit_file', { file_path: source }, ctx, invoke)) results.push(row);
  at.equal(results.length, 1);
  at.equal(fs.readFileSync(source, 'utf8'), 'after formatted');
  var checkpoint = hs.logs(ctx.workspace)[0].checkpointId;
  at.ok(checkpoint);
  fs.writeFileSync(source, 'manual');
  var conflict = await cm.undoCheckpointById(checkpoint, ctx.workspace, ctx.sessionId);
  at.equal(conflict.success, false);
  at.equal(fs.readFileSync(source, 'utf8'), 'manual');
  fs.writeFileSync(source, 'after formatted');
  var restored = await cm.undoCheckpointById(checkpoint, ctx.workspace, ctx.sessionId);
  at.equal(restored.success, true, restored.message);
  at.equal(fs.readFileSync(source, 'utf8'), 'after');
  await hm.manage('disable_hook', { hookId: hook.id, duration: 'current_task' }, ctx);
  at.ok(hs.paused(ctx.sessionId, hook.id));
  hs.reset(ctx.sessionId);
  await at.rejects(hm.manage('test_hook', { hookId: hook.id, file: '../outside' }, ctx), /workspace/);
}

ts.test('Plan and Act preserve reviewed revisions and enforce all modes for detached research', workflows);
ts.test('nine chat tools require review, persist approvals and reject altered commands', lifecycle);
ts.test('file hooks filter paths, preserve argument boundaries and checkpoint changes', files);

async function protection(t) {
  var ctx = fixture(t);
  var name = 'mcp__docs__search';
  var meta = { category: 'mcp', readOnly: true, researchEligible: true };
  wm.change(ctx.sessionId, 'plan');
  at.equal(wm.permitted(ctx.sessionId, name, meta), false);
  wm.setResearch(name, meta);
  at.equal(wm.permitted(ctx.sessionId, name, meta), true);
  at.equal(wm.permitted(ctx.sessionId, name, { ...meta }), false);
  wm.change(ctx.sessionId, 'act');
  var args = { name: 'timer', event: 'beforeAgentFinish', command: process.execPath,
    args: ['-e', 'setTimeout(process.exit, 6000)'], timeoutMs: 300, onFailure: 'warn' };
  await at.rejects(hm.manage('create_hook', { ...args, args: ['-e', '${workspace}'] }, ctx), /script file/);
  var hook = await hm.manage('create_hook', args, ctx);
  vs.workspace.isTrusted = false;
  await hd.finish(ctx);
  at.equal(ctx.events.length, 0);
  vs.workspace.isTrusted = true;
  await hd.finish(ctx);
  at.equal(hs.logs(ctx.workspace)[0].status, 'timeout');
  await hm.manage('update_hook', { hookId: hook.id, changes: { timeoutMs: 8000 } }, ctx);
  ctx.signal = { stopped: false };
  function cancel() { ctx.signal.stopped = true; }
  setTimeout(cancel, 150);
  await hd.finish(ctx);
  at.equal(hs.logs(ctx.workspace)[0].status, 'cancelled');
}

async function events(t) {
  var ctx = fixture(t);
  var args = { name: 'evidence', command: process.execPath, args: ['-e', 'console.log(process.argv[1])', '${event}'] };
  for (var event of ['beforeSubagentStart', 'afterSubagentFinish', 'beforeAgentFinish', 'afterAgentFinish', 'afterActFinish']) {
    await hm.manage('create_hook', { ...args, event }, ctx);
  }
  var child = { ...ctx, sessionId: 'child', rootSessionId: ctx.sessionId };
  await hd.dispatch('beforeSubagentStart', child);
  await hd.finish(child, true);
  await hd.finish(ctx);
  var results = [];
  for (var item of hs.logs(ctx.workspace)) results.push(item.output.trim());
  at.deepEqual(results, ['afterActFinish', 'afterAgentFinish', 'beforeAgentFinish', 'afterSubagentFinish', 'beforeSubagentStart']);
}

ts.test('Plan research expires on reconnect and trusted commands respect timeout and cancellation', protection);
ts.test('Subagent and main completion events run in order without duplicate validation', events);

async function handoff(t) {
  var ctx = fixture(t);
  var home = process.env.HOME;
  var profile = process.env.USERPROFILE;
  process.env.HOME = ctx.workspace;
  process.env.USERPROFILE = ctx.workspace;
  function restore() {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    if (profile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = profile;
  }
  t.after(restore);
  var requests = [];
  async function provider(url, options) {
    var body = options?.body || await url.text();
    requests.push(JSON.parse(body));
    var delta = { content: requests.length === 1 ? 'Review parser and verify fixtures.' : 'Verified.' };
    var chunk = JSON.stringify({ choices: [{ index: 0, delta }] });
    return new Response('data: ' + chunk + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  t.mock.method(globalThis, 'fetch', provider);
  var id = 'offline-plan';
  ctx.sessionId = id;
  var config = { provider: 'ollama', model: 'fixture', baseUrl: 'https://offline.invalid', contextWindow: 32768, toolLoading: 'full' };
  await hm.manage('create_hook', { name: 'verification', event: 'beforeAgentFinish', command: process.execPath, args: ['-e', 'console.log("checked")'] }, ctx);
  wm.change(id, 'plan');
  var first = await al.runAgentLoop('Plan a parser review', { ...config }, ctx);
  at.ok(first.done);
  at.equal(hs.logs(ctx.workspace).length, 0);
  at.match(requests[0].messages[0].content, /PLAN MODE/);
  at.doesNotMatch(JSON.stringify(requests[0].tools), /"name":"write_file"/);
  at.equal(wm.change(id, 'act', 1), true);
  var last = await al.runAgentLoop('Implement the reviewed plan', { ...config }, ctx);
  at.ok(last.done);
  at.match(requests[1].messages[0].content, /Approved plan revision 1[\s\S]*Review parser/);
  at.match(JSON.stringify(requests[1].tools), /"name":"write_file"/);
  at.equal(wm.state(id).completed, true);
  at.deepEqual(last.completedPlan, { revision: 1, text: 'Review parser and verify fixtures.' });
  at.ok(wm.state(id).completedAt > 0);
  at.equal(wm.complete(id), undefined);
  wm.dismiss(id, 2);
  at.ok(!wm.state(id).dismissed);
  wm.dismiss(id, 1);
  at.ok(wm.state(id).dismissed);
  at.equal(wm.state(id).approved, last.completedPlan.text);
  at.equal(hs.logs(ctx.workspace).length, 1);
  wm.change(id, 'plan');
  var release = pm.reserveMode(id);
  wm.forget(id, pm.isModeLocked);
  at.ok(wm.planning(id));
  release();
  at.equal(wm.state(id).revision, 0);
  at.equal(hs.logs(ctx.workspace)[0].status, 'passed');
}

ts.test('Real agent loop sends read-only Plan and executes approved Act validation once', handoff);

async function media(t) {
  var ctx = fixture(t);
  var chat = { workPicker: { value: 'plan' }, input: { value: 'keep my draft' } };
  for (var model of ['agnes-image-2.5-flash', 'sora-video']) {
    at.equal(mn.syncChatModel(chat, model, 'fixture', true), true);
    at.match(chat.input.placeholder, /plan/);
    at.equal(chat.input.value, 'keep my draft');
    chat.workPicker.value = 'act';
    at.equal(mn.syncChatModel(chat, model, 'fixture'), false);
    chat.workPicker.value = 'plan';
  }
  wm.change(ctx.sessionId, 'plan');
  var count = 0;
  async function redirect() {
    count++;
    return new Response(null, { status: 302, headers: { location: 'http://1.1.1.1/' } });
  }
  t.mock.method(globalThis, 'fetch', redirect);
  var result = await call(ctx, 'web_request', { url: 'https://1.1.1.1/' });
  at.equal(result.success, false);
  at.match(result.message, /HTTPS redirects/);
  at.equal(count, 1);
  at.equal(wm.permitted(ctx.sessionId, 'web_request', null, { url: 'https://u:p@example.org' }), false);
}

async function automatic(t) {
  var ctx = fixture(t);
  var args = { name: 'check', command: process.execPath, args: ['-e', 'console.log("ok")'] };
  var saved = await hm.manage('create_hook', { ...args, event: 'afterToolCall' }, ctx);
  await hm.manage('create_hook', { ...args, event: 'onToolError' }, ctx);
  async function* success() { yield { type: 'result', result: 'yes' }; }
  async function* failed() { yield { type: 'error', error: 'no' }; }
  async function* thrown() { throw new Error('handler failure'); }
  async function run(invoke) {
    var results = [];
    for await (var event of hd.around('sample', {}, ctx, invoke)) results.push(event);
    return results;
  }
  await run(success);
  await run(failed);
  async function* rejected() { yield { type: 'tool_result', status: 'failed' }; }
  await run(rejected);
  await at.rejects(run(thrown), /handler failure/);
  var logs = hs.logs(ctx.workspace);
  at.equal(logs.length, 4);
  at.equal(logs[3].event, 'afterToolCall');
  at.equal(logs[2].event, 'onToolError');
  at.equal(logs[1].event, 'onToolError');
  at.equal(logs[0].event, 'onToolError');
  var rows = hs.read(ctx.workspace);
  var before = JSON.stringify(rows);
  rows[0].enabled = false;
  hs.write(ctx.workspace, rows, before);
  at.equal((await he.run(saved, ctx)).status, 'skipped');
  await at.rejects(hm.manage('update_hook', { hookId: saved.id, changes: {} }, ctx), /fields/);
  await at.rejects(hm.manage('disable_hook', { hookId: saved.id, duration: 'invalid' }, ctx), /duration/);
}

async function permissionMatrix(t) {
  var ctx = fixture(t);
  var parent = ctx.sessionId;
  var child = parent + '-direct';
  for (var mode of ['askFirst', 'autoRead', 'autoEdit', 'fullAccess']) {
    pm.setPermissionMode(parent, mode);
    for (var work of ['plan', 'act']) {
      wm.change(parent, work);
      var finish = pm.reserveMode(parent, null, child);
      for (var id of [parent, child]) {
        at.equal(wm.state(id).workMode, work);
        at.equal(pm.getPermissionMode(id), mode);
        at.equal(pm.toolPolicy(id, 'run_terminal', {}), work === 'plan' ? 'deny' : mode === 'fullAccess' ? 'allow' : 'ask');
        at.equal(pm.toolPolicy(id, 'write_file', { file_path: 'test.txt' }, parent), work === 'plan' ? 'deny' : ['autoEdit', 'fullAccess'].includes(mode) ? 'allow' : 'ask');
        for (var tool of hm.actions) {
          at.equal(pm.toolPolicy(id, tool, {}), work === 'plan' || id === child ? 'deny' : mode === 'fullAccess' ? 'allow' : 'ask');
        }
      }
      finish();
      at.equal(pm.isModeLocked(parent), false);
    }
  }
  await hm.manage('create_hook', { name: 'cleanup', command: process.execPath, args: ['--version'], event: 'onAgentCancel' }, ctx);
  await hd.terminal('onAgentCancel', { ...ctx, planning: true, sessionId: child });
  at.equal(hs.logs(parent).length, 0);
}

ts.test('Plan preserves media drafts and refuses insecure research redirects', media);
ts.test('Hook dispatch covers legacy and thrown tool results and rechecks queued approvals', automatic);
ts.test('Both workflows retain all four permissions for directly spawned subagents', permissionMatrix);

async function manualReview(t) {
  var ctx = fixture(t);
  var hook = await hm.manage('create_hook', { name: 'one time', event: 'beforeAgentFinish', enabled: false,
    command: process.execPath, args: ['-e', 'console.log(process.argv[1])', '${timestamp}'] }, ctx);
  var reviewed;
  function delay(resolve) { setTimeout(resolve, 25); }
  async function inspect(detail) {
    reviewed = JSON.parse(detail.slice(detail.indexOf('\n') + 1)).args[2];
    await new Promise(delay);
  }
  ctx.review = inspect;
  var request = { hookId: hook.id, dryRun: false };
  var result = await hm.manage('test_hook', request, ctx);
  at.equal(result.output.trim(), reviewed);
  at.equal(hs.approved(ctx.workspace, hook), false);
  function remove() {
    hs.write(ctx.workspace, [], JSON.stringify(hs.read(ctx.workspace)));
  }
  ctx.review = remove;
  var stale = await hm.manage('test_hook', request, ctx);
  at.equal(stale.status, 'failed');
  at.match(stale.output, /changed during review/);
}

ts.test('One-time hooks keep reviewed arguments and reject removal during approval', manualReview);

async function concurrentHooks(t) {
  var ctx = fixture(t);
  var first = pa.join(ctx.workspace, 'first.js');
  var second = pa.join(ctx.workspace, 'second.js');
  fs.writeFileSync(first, '');
  fs.writeFileSync(second, '');
  var hook = await hm.manage('create_hook', { name: 'format', event: 'afterFileEdit', command: process.execPath,
    args: ['-e', 'setTimeout(require("fs").appendFileSync, 150, process.argv[1], process.argv[2])', '${file}', '${agentName}'] }, ctx);
  var abort = new AbortController();
  var firstRun = he.run(hook, { ...ctx, file: first, agentName: 'A' });
  var pending = he.run(hook, { ...ctx, file: first, agentName: 'B', signal: abort });
  var third = he.run(hook, { ...ctx, file: first, agentName: 'C' });
  var independent = he.run(hook, { ...ctx, file: second, agentName: 'D' });
  await Promise.resolve();
  abort.abort();
  var results = await Promise.all([firstRun, pending, third, independent]);
  at.equal(results[1].status, 'cancelled');
  at.equal(fs.readFileSync(first, 'utf8'), 'AC');
  at.equal(fs.readFileSync(second, 'utf8'), 'D');
  var runs = new Set();
  var active = new Set();
  var peak = 0;
  for (var event of ctx.events) {
    var row = event.hook;
    if (row.status === 'queued') continue;
    if (row.status === 'running') {
      at.ok(!active.has(row.target));
      active.add(row.target);
      peak = Math.max(peak, active.size);
    } else {
      if (row.status !== 'cancelled') active.delete(row.target);
      runs.add(row.executionId);
    }
  }
  at.equal(active.size, 0);
  at.equal(peak, 2);
  at.equal(runs.size, 4);
  hs.initialize(ctx.context);
  at.equal(hs.logs(ctx.workspace).length, 4);
}

async function failurePolicies(t) {
  var ctx = fixture(t);
  var failed = { name: 'fail', event: 'afterToolCall', command: process.execPath,
    args: ['-e', 'process.exit(7)'], onFailure: 'block' };
  await hm.manage('create_hook', failed, ctx);
  var calls = 0;
  async function* invoke() {
    calls++;
    yield { type: 'tool_result', success: true };
  }
  for await (var result of hd.around('sample', {}, ctx, invoke)) {
    at.ok(result.hookBlocked && result.toolCompleted);
    at.match(result.message, /already completed.*exit 7/);
  }
  at.equal(calls, 1);
  var retry = await hm.manage('create_hook', { ...failed, event: 'beforeAgentFinish', onFailure: 'retry',
    args: ['-e', 'var fs=require("fs");if(!fs.existsSync("attempt")){fs.writeFileSync("attempt","1");process.exit(3)}'] }, ctx);
  await hd.finish(ctx);
  var rows = hs.logs(ctx.workspace, { hookId: retry.id });
  at.equal(rows.length, 2);
  at.equal(rows[0].status, 'passed');
  at.equal(rows[0].retryOf, rows[1].executionId);
  var ask = await hm.manage('create_hook', { ...failed, event: 'beforeAgentStart', onFailure: 'ask' }, ctx);
  var controller = new AbortController();
  function pending() {}
  function waitForReview() {
    controller.abort();
    return new Promise(pending);
  }
  t.mock.method(vs.window, 'showWarningMessage', waitForReview);
  await hd.dispatch(ask.event, { ...ctx, signal: controller.signal });
  at.equal(hs.logs(ctx.workspace)[0].code, 7);
}

async function stopHooks(t) {
  var ctx = fixture(t);
  var args = { name: 'stop', event: 'beforeAgentFinish', command: process.execPath,
    args: ['-e', 'setTimeout(process.exit, 10000)'], onFailure: 'retry' };
  await hm.manage('create_hook', args, ctx);
  await hm.manage('create_hook', { ...args, name: 'must not start', args: ['--version'] }, ctx);
  var controller = new AbortController();
  ctx.signal = controller;
  function stop() { controller.abort(); }
  setTimeout(stop, 150);
  await hd.finish(ctx);
  var rows = hs.logs(ctx.workspace);
  at.equal(rows.length, 1);
  at.equal(rows[0].status, 'cancelled');
  at.equal(rows[0].name, 'stop');
  var cleanup = await hm.manage('create_hook', { ...args, event: 'onAgentCancel', args: ['-e', 'process.exit(3)'] }, { ...ctx, signal: null });
  await hd.cancel(ctx);
  at.equal(hs.logs(ctx.workspace, { hookId: cleanup.id }).length, 1);
}

ts.test('Concurrent hooks isolate files and remove cancelled waiters without losing logs', concurrentHooks);
ts.test('Post-tool failures preserve side effects, retry once and release pending questions on stop', failurePolicies);
ts.test('Abort cancels the process and suppresses retries and remaining hooks', stopHooks);
