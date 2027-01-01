import * as test from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as blobs from '../../src/extension/repository/chats/toolBlobStore.js';
import * as capacity from '../../src/extension/manager/subagents/providerCapacity.js';
import * as resources from '../../src/extension/manager/subagents/sharedExecutionBudget.js';
import * as selection from '../../src/extension/tools/registry/selectTools.js';
import * as ollama from '../../src/extension/providers/providerOllama.js';
import * as report from '../../src/UI/manager/chats/executionReport.js';
import * as rules from '../../src/extension/context/workspace/projectInstructions.js';
import * as doctor from '../../src/extension/environment/doctor.js';
import * as sections from '../../src/extension/manager/diffs/sections.js';
import * as agent from '../../src/extension/manager/chats/chatAgentRunner.js';
import * as chats from '../../src/extension/manager/chats/conversationsService.js';
import * as inbox from '../../src/extension/manager/chats/inbox.js';
import * as branch from '../../src/extension/manager/chats/branching.js';
import * as tools from '../../src/extension/tools/tools.js';
import * as registry from '../../src/extension/tools/toolRegistry.js';
import * as language from '../../src/extension/tools/language/languageTools.js';
import * as editor from '../../src/extension/manager/models/editorSuggestions.js';
import * as models from '../../src/extension/manager/models/roles.js';
import * as profile from '../../src/extension/agents/prompt/modelProfile.js';
import * as behavior from '../../src/extension/repository/settings/modelBehaviorStore.js';
import * as ledger from '../../src/extension/manager/agent/verificationLedger.js';
import * as adaptive from '../../src/extension/agents/prompt/adaptivePrompt.js';
import * as responsive from '../../src/extension/manager/browser/responsive.js';

tools.registerAllTools();

async function workspace(t) {
  var root = await fs.mkdtemp(path.join(os.tmpdir(), 'coderun-feature-'));
  async function clean() { await fs.rm(root, { recursive: true, force: true }); }
  t.after(clean);
  return root;
}

function host(root) {
  var events = [];
  var values = new Map();
  function get(key, fallback) { return values.get(key) ?? fallback; }
  async function update(key, value) { values.set(key, value); }
  function postMessage(message) { events.push(message); return true; }
  return { context: { globalStorageUri: { fsPath: root }, globalState: { get, update }, workspaceState: { get, update } },
    webview: { postMessage }, events };
}

async function scoped(t) {
  var root = await workspace(t);
  var dir = path.join(root, 'ui');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'base');
  await fs.writeFile(path.join(dir, 'AGENTS.md'), 'frontend');
  var ctx = {};
  assert.match(await rules.scoped(root), /base/);
  assert.match(await rules.beforeChange(root, 'ui/app.js', ctx), /frontend/);
  assert.equal(await rules.beforeChange(root, 'ui/app.js', ctx), '');
  assert.equal(await rules.beforeChange(root, 'api/main.js', ctx), '');
  await fs.writeFile(path.join(dir, 'AGENTS.md'), 'updated');
  assert.match(await rules.beforeChange(root, 'ui/app.js', ctx), /updated/);
  var folder = path.join(root, '.agents', 'skills', 'example');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'SKILL.md'), '---\nname: example\ndescription: brief\n---\nfull text');
  assert.doesNotMatch(await rules.describe(root), /full text/);
  assert.match(await rules.load(root, 'example', 'skills'), /full text$/);
  var invalid = path.join(root, '.agents', 'skills', 'invalid-header');
  await fs.mkdir(invalid);
  await fs.writeFile(path.join(invalid, 'SKILL.md'), '---\nname: invalid-header\nno closing delimiter');
  await assert.rejects(rules.load(root, 'invalid-header', 'skills'), /unavailable/);
  await fs.unlink(path.join(dir, 'AGENTS.md'));
  assert.equal(await rules.beforeChange(root, 'ui/app.js', ctx), '');
  await fs.mkdir(path.join(root, '.coderun', 'commands'), { recursive: true });
  await fs.writeFile(path.join(root, '.coderun', 'commands', 'demo.md'), 'explain $ARGUMENTS');
  assert.equal(await rules.load(root, 'demo', 'commands', 'a\nb'), 'explain a\nb');
  await fs.writeFile(path.join(root, 'package.json'), '{"dependencies":{"@scope/example":"latest"},"scripts":{"test":"exit 1"},"packageManager":"pnpm@10"}');
  var report = await doctor.inspect(root);
  assert.deepEqual(report.missingLocalModules, ['@scope/example']);
  assert.ok(report.checks.includes('pnpm run test'));
  assert.ok(doctor.hardware().totalBytes > 0);
}

async function steer(t) {
  var root = await workspace(t);
  var fixture = host(root);
  var previous = globalThis.fetch;
  var count = 0;
  var id = 'steering-test';
  async function provider(url, options) {
    var body = JSON.parse(options.body);
    count++;
    if (count === 1) {
      var runId;
      for (var msg of fixture.events) if (msg.event?.type === 'run_started') runId = msg.event.runId;
      var message = { conversationId: id, runId, action: 'queue', text: 'Correction: answer blue' };
      await inbox.route({ ...fixture, message });
      var entry = fixture.events.at(-1).rows[0];
      assert.equal(inbox.pending(id), false);
      await inbox.route({ ...fixture, message: { ...message, action: 'send', id: entry.id } });
      assert.equal(inbox.pending(id), true);
      await inbox.route({ ...fixture, message: { conversationId: id, runId, action: 'queue', text: 'Second task' } });
    } else {
      var prompts = [];
      for (var item of body.messages) if (item.role === 'user') prompts.push(item.content);
      assert.match(JSON.stringify(prompts), /Answer red.*Correction: answer blue/);
      assert.equal(JSON.stringify(prompts).split('Correction: answer blue').length, 2);
      var rows;
      var updates = [];
      for (var event of fixture.events) {
        if (event.type === 'inboxState') rows = event.rows;
        if (event.event?.steering) updates.push(event.event);
      }
      assert.equal(updates.length, 1);
      assert.equal(updates[0].messages[0].content, 'Correction: answer blue');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].text, 'Second task');
    }
    var delta = { content: count === 1 ? 'Original response' : 'blue' };
    return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  globalThis.fetch = provider;
  try {
    await agent.startChatSession({ conversationId: id, promptId: 'initial', provider: 'ollama', model: 'fixture', contextWindow: 32768,
      workspaceFolder: root, history: [], message: 'Answer red' }, fixture.webview, fixture.context);
    assert.equal(count, 2);
    assert.equal(fixture.events.at(-1).next?.text, 'Second task');
    var record = await chats.loadCanonicalConversationForRange(fixture.context, id);
    var contents = [];
    for (var row of record.messages) contents.push(row.content);
    assert.deepEqual(contents, ['Answer red','Original response','Correction: answer blue','blue']);
    var points = branch.boundaries(record.messages);
    assert.equal(points.length, 2);
    var prefix = branch.prefix(record, points[0].index);
    assert.equal(prefix.length, 2);
    assert.notEqual(prefix[0].msgId, record.messages[0].msgId);
  } finally { globalThis.fetch = previous; }
}

async function preflight(t) {
  var root = await workspace(t);
  var fixture = host(root);
  var previous = globalThis.fetch;
  var id = 'preflight-steering';
  var sent = [];
  var submitted;
  function postMessage(message) {
    fixture.events.push(message);
    if (!submitted && message.event?.status === 'calling_api') {
      submitted = inbox.route({ ...fixture, message: { conversationId: id, runId: message.event.runId, action: 'steer', text: 'Include green' } });
    }
    return true;
  }
  async function provider(url, options) {
    sent.push(JSON.parse(options.body).messages);
    return new Response('data: {"choices":[{"index":0,"delta":{"content":"green"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  }
  fixture.webview.postMessage = postMessage;
  globalThis.fetch = provider;
  try {
    await agent.startChatSession({ conversationId: id, promptId: 'initial', provider: 'ollama', model: 'fixture', contextWindow: 32768,
      workspaceFolder: root, history: [], message: 'List colors' }, fixture.webview, fixture.context);
    await submitted;
    assert.equal(sent.length, 1);
    var record = await chats.loadCanonicalConversationForRange(fixture.context, id);
    assert.equal(record.messages.at(-1).content, 'green');
    assert.match(JSON.stringify(sent[0]), /List colors.*Include green/);
  } finally { globalThis.fetch = previous; }
}

async function interruptedQueue(t) {
  var root = await workspace(t);
  var fixture = host(root);
  var id = 'interrupted-queue';
  var previous = globalThis.fetch;
  var state = fixture.context.workspaceState;
  var key = 'coderun.inbox.' + id;
  async function action(action, runId, row) {
    await inbox.route({ ...fixture, message: { action, runId, conversationId: id, text: 'Same text', id: row?.id } }, chats.loadCanonicalConversationForRange);
    return fixture.events.at(-1);
  }
  inbox.open(id, 'source', fixture.context, fixture.webview);
  var first = (await action('queue', 'source')).rows[0];
  var second = (await action('queue', 'source')).rows[1];
  var third = (await action('queue', 'source')).rows[2];
  await inbox.close(id, 'source', true);
  assert.equal(fixture.events.at(-1).next.id, first.id);
  var calls = 0;
  async function provider() {
    calls++;
    if (calls === 1) {
      assert.deepEqual(state.get(key), [second, third]);
      var runId;
      for (var msg of fixture.events) if (msg.event?.type === 'run_started') runId = msg.event.runId;
      await action('send', runId, second);
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"Original"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    assert.deepEqual(state.get(key), [third]);
    return new Response('{"error":{"message":"Interrupted fixture"}}', { status: 422 });
  }
  globalThis.fetch = provider;
  try {
    await agent.startChatSession({ conversationId: id, promptId: first.id, queuedId: first.id, provider: 'ollama', model: 'fixture',
      contextWindow: 32768, workspaceFolder: root, history: [], message: first.text }, fixture.webview, fixture.context);
  } finally { globalThis.fetch = previous; }
  assert.equal(calls, 2);
  assert.equal(fixture.events.at(-1).next, null);
  assert.deepEqual(state.get(key), [third]);
  // Simulate a restart between journal recovery and queue persistence.
  await state.update(key, [first, second, third]);
  assert.deepEqual((await action('list')).rows, [third]);
  assert.deepEqual(state.get(key), [third]);
  inbox.open(id, 'reserved', fixture.context, fixture.webview, third.id, third.text);
  await inbox.close(id, 'reserved', false);
  assert.deepEqual((await action('list')).rows, [third]);
  inbox.open(id, 'cancel', fixture.context, fixture.webview);
  await action('send', 'cancel', third);
  assert.equal((await inbox.take(id, new Set())).length, 1);
  await inbox.close(id, 'cancel', false);
  assert.equal((await action('list')).rows[0].id, third.id);
  await inbox.clear(fixture.context, id);
}

async function queue(t) {
  var fixture = host(await workspace(t));
  var id = 'queue';
  inbox.open(id, 'one', fixture.context, fixture.webview);
  async function action(action, text, entry) {
    await inbox.route({ ...fixture, message: { conversationId: id, runId: 'one', action, text, id: entry } });
    return fixture.events.at(-1);
  }
  await action('queue', 'a');
  var second = (await action('queue', 'b')).rows[1].id;
  await action('edit', 'changed', second);
  assert.equal((await action('up', '', second)).rows[0].text, 'changed');
  await inbox.close(id, 'one', false);
  assert.equal(fixture.events.at(-1).next, null);
  assert.equal((await action('list')).rows.length, 2);
  assert.equal((await action('remove', '', second)).rows.length, 1);
  var active = (await action('list')).rows[0];
  inbox.open(id, 'two', fixture.context, fixture.webview, active.id, active.text);
  assert.deepEqual((await action('list')).rows, []);
  assert.ok((await action('send', active.text, active.id)).error);
  var message = { conversationId: id, runId: 'two', action: 'queue', text: 'also test' };
  await inbox.route({ ...fixture, message });
  var row = fixture.events.at(-1).rows[0];
  message = { ...message, id: row.id, action: 'send' };
  var writing = inbox.route({ ...fixture, message });
  assert.equal(await inbox.pendingAfterWrites(id), true);
  await writing;
  await inbox.route({ ...fixture, message });
  assert.equal((await inbox.take(id)).length, 1);
  assert.deepEqual(await inbox.take(id), []);
  assert.deepEqual((await action('list')).rows, []);
  var child = new Set();
  assert.equal((await inbox.take(id, child)).length, 1);
  assert.deepEqual(await inbox.take(id, child), []);
  await inbox.accept(id, 'two');
  await inbox.close(id, 'two', true);
  assert.deepEqual((await action('list')).rows, []);
  await inbox.clear(fixture.context, id);
}

function partial() {
  var original = 'old\r\nanchor\r\nlast';
  var next = 'new\r\nanchor\r\nchanged';
  var parts = sections.sections(original, next);
  assert.equal(sections.compose(parts, new Set([0])), 'new\r\nanchor\r\nlast');
  assert.equal(sections.compose(parts, new Set()), original);
  assert.equal(sections.compose(parts, new Set([0,2])), next);
  assert.equal(language.editedText('abc', [{ start: 0, end: 1, text: 'd' }, { start: 2, end: 3, text: 'f' }]), 'dbf');
  assert.throws(overlap, /overlapping/);
  function overlap() { language.editedText('abcd', [{ start: 1, end: 3, text: '' }, { start: 2, end: 4, text: '' }]); }
}

async function writeSelection(t) {
  var root = await workspace(t);
  var file = path.join(root, 'example.txt');
  var before = 'old\nanchor\nlast';
  var content = 'new\nanchor\nchanged';
  await fs.writeFile(file, before);
  var result;
  var context = { workspace: root, sessionId: 'selected', instructionSession: {} };
  for await (var event of registry.execute('write_file', { file_path: 'example.txt', content }, context)) {
    if (event.type === 'request_diff') {
      var parts = sections.sections(event.original_content, event.new_content);
      event.deferred.resolve({ accepted: true, approvedContent: sections.compose(parts, new Set([0])) });
    }
    if (event.type === 'tool_result') result = event;
  }
  assert.ok(result.success, result.message);
  assert.ok(result.partial && result.checkpoint_id);
  assert.equal(await fs.readFile(file, 'utf8'), 'new\nanchor\nlast');
  assert.equal(result.diffSnapshot.new_content, 'new\nanchor\nlast');
  for await (var repeat of registry.execute('write_file', { file_path: 'example.txt', content }, context)) {
    assert.notEqual(repeat.type, 'request_diff');
    if (repeat.type === 'tool_result') assert.equal(repeat.rejected, true);
  }
  assert.equal(await fs.readFile(file, 'utf8'), 'new\nanchor\nlast');
}

test.test('partial approval writes and snapshots only the accepted change', writeSelection);

function model() {
  var cfg = { model: 'small', provider: 'mock', contextLength: 4096 };
  profile.configure(cfg);
  assert.equal(cfg.resolvedProfile, 'balanced');
  profile.observe(cfg, false, 'invalid argument', 'run_terminal');
  profile.observe(cfg, false, 'invalid argument', 'read_file', { denied: true });
  assert.deepEqual(behavior.history(cfg), []);
  profile.observe(cfg, false, 'old_string not found', 'edit_file');
  profile.observe(cfg, false, 'old_string not found', 'edit_file');
  profile.observe(cfg, true, '', 'list_directory');
  assert.ok(cfg.behaviorReasons.includes('patch matching'));
  assert.match(adaptive.build('test', '', { providerConfig: { learn: true } }), /beginner/);
  assert.match(adaptive.build('test', '', { providerConfig: { learn: true, learningDetail: 'errors' } }), /only encountered errors/);
  assert.doesNotMatch(adaptive.build('test', '', { providerConfig: { learn: false } }), /beginner/);
  assert.equal(editor.clean('something)', ')'), 'something');
  assert.equal(editor.clean('already', 'already present'), '');
  assert.ok(models.names.includes('prediction'));
  assert.equal(registry.isMutation('rename_symbol'), true);
  assert.equal(registry.isReadOnly('get_implementations'), true);
}

async function browser() {
  var ctx = {};
  for await (var result of responsive.check({ pageId: 'missing' }, {})) {
    assert.equal(result.success, false);
    ledger.record(ctx, 'check_responsive_layout', {}, result, 'failed', 'check');
  }
  assert.equal(ledger.summarize(ctx).checks[0].status, 'unavailable');
  var viewports = [{ width: 390, height: 844, status: 'passed', risks: [] }];
  var browserAssertion = { id: 'view', status: 'passed', passed: true, checks: [], viewports };
  ledger.record(ctx, 'check_responsive_layout', {}, { success: true, browserAssertion }, 'succeeded', 'check2');
  ledger.invalidate(ctx);
  assert.equal(ledger.summarize(ctx).checks[1].status, 'stale');
  viewports[0].image = 'original.png';
  var updated = { ...browserAssertion, viewports: [{ ...viewports[0], image: 'fixed.png' }] };
  ledger.record(ctx, 'check_responsive_layout', {}, { success: true, browserAssertion: updated }, 'succeeded', 'check3');
  var latest = ledger.summarize(ctx).checks[1];
  assert.equal(latest.earlier[0].shots[0].image, 'original.png');
  assert.equal(latest.viewports[0].image, 'fixed.png');
  ctx.config = { walkthroughHistory: 0 };
  ledger.record(ctx, 'check_responsive_layout', {}, { success: true, browserAssertion: updated }, 'succeeded', 'check4');
  assert.equal(ledger.summarize(ctx).checks[1].earlier, undefined);
}

test.test('nested instructions, skill discovery, command substitution and doctor', scoped);
test.test('steering preserves both responses before dispatching a queued task', steer);
test.test('send during request preparation reaches the first generation', preflight);
test.test('failed turns retire automatic and steering messages, preserving identical unsent entries across recovery', interruptedQueue);
test.test('queue edit, order, cancellation and persistence', queue);
test.test('partial approval and native edits preserve intended ranges', partial);
test.test('independent model observations, learning and editor roles', model);
test.test('browser unavailable and stale viewport evidence', browser);

async function recovered(t) {
  var fixture = host(await workspace(t));
  var id = 'recovered';
  async function enqueue(runId, text) {
    await inbox.route({ ...fixture, message: { conversationId: id, runId, action: 'queue', text } });
    return fixture.events.at(-1).rows.at(-1).id;
  }
  inbox.open(id, 'old', fixture.context, fixture.webview);
  await enqueue('old', 'wait for me');
  await inbox.close(id, 'old', false);
  inbox.open(id, 'new', fixture.context, fixture.webview);
  var queued = await enqueue('new', 'safe');
  await inbox.close(id, 'new', true);
  assert.equal(fixture.events.at(-1).next, null);
  function stale() { inbox.open(id, 'next', fixture.context, fixture.webview, queued, 'different'); }
  assert.throws(stale, /changed/);
  inbox.open(id, 'next', fixture.context, fixture.webview, queued, 'safe');
  await inbox.accept(id, 'next');
  await inbox.close(id, 'next', true);
  assert.equal(fixture.events.at(-1).next, null);
  assert.equal(fixture.events.at(-1).rows[0].text, 'wait for me');
  assert.throws(stale, /completed/);
  await inbox.clear(fixture.context, id);
}

async function environment(t) {
  var root = await workspace(t);
  var session = {};
  await fs.writeFile(path.join(root, 'package.json'), '{"engines":{"node":">=20"}}');
  await fs.writeFile(path.join(root, '.env.example'), 'TOKEN=template-secret\nPORT=3000');
  await fs.writeFile(path.join(root, '.env'), 'export TOKEN=local-secret\n');
  doctor.observe(session, { command: 'node --version', stdout: 'v18.20.1\n', exit_code: 0, success: true });
  var result = await doctor.inspect(root, { instructionSession: session }, 'https://example.com:1111');
  assert.equal(result.versionChecks.node.satisfies, false);
  assert.match(result.port, /local HTTP/);
  assert.deepEqual(result.absentFromLocalEnv, ['PORT']);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  await fs.writeFile(path.join(root, 'package.json'), '{"engines":{"node":"^18.0.0"}}');
  assert.equal((await doctor.inspect(root, { instructionSession: session })).versionChecks.node.satisfies, true);
  var serverReadiness = { status: 'ready', url: 'http://localhost:3000/', httpStatus: 200 };
  doctor.observe(session, { command: 'npm run dev --token secret', exit_code: 0, success: true, serverReadiness });
  assert.doesNotMatch(report.markdown(session), /secret/);
  doctor.observe(session, { command: 'npm run dev', exit_code: null, success: true, serverReadiness });
  assert.match(report.markdown(session), /npm run dev/);
}

function historical() {
  var verification = { passed: true, checks: [{ kind: 'test', status: 'passed' }] };
  var source = { messages: [{ role: 'assistant', tool_calls: [{ id: 'one' }] },
    { role: 'tool', tool_call_id: 'one', result: { content: 'observed' } },
    { role: 'assistant', content: 'done', completionEvidence: { verification, verified: true } }] };
  assert.equal(branch.boundaries(source.messages).length, 1);
  var cloned = branch.prefix(source, 2);
  assert.equal(cloned[1].content, 'observed');
  assert.match(report.markdown(cloned[2].completionEvidence), /Stale/);
  assert.equal(verification.checks[0].status, 'passed');
  assert.equal(branch.boundaries(source.messages.slice(1)).length, 0);
}

function fullHistory() {
  var cfg = { provider: 'mock', model: 'fixture', contextLength: 8192 };
  var available = registry.getDefinitions({ agentType: 'root', modelModality: 'chat' });
  var history = [{ role: 'user', content: 'x'.repeat(50000) }];
  var loaded = selection.select(cfg, available, 'get_call_hierarchy', null, history);
  var names = new Set();
  for (var tool of loaded) names.add(tool.function.name);
  for (var name of ['discover_tools', 'read_file', 'write_file', 'get_call_hierarchy']) assert.ok(names.has(name), name);
  assert.ok(loaded.length < available.length);
}

test.test('pre-compaction history preserves Act tools and explicit requests', fullHistory);

function mixedBatch() {
  var cfg = { model: 'mixed', provider: 'fixture' };
  for (var i = 0; i < 2; i++) {
    var batch = {};
    profile.observe(cfg, false, 'missing required argument', 'read_file', {}, batch);
    profile.observe(cfg, true, '', 'list_directory', {}, batch);
    profile.finishBatch(cfg, batch);
  }
  assert.deepEqual(cfg.behaviorReasons, ['batch syntax']);
  for (var j = 0; j < 600; j++) profile.finishBatch(cfg, { observed: true });
  assert.ok(behavior.history(cfg)[0].attempts <= 255);
  assert.equal(cfg.resolvedProfile, 'balanced');
}

async function suffix() {
  assert.equal(editor.describeChange('var old = 0', 'var next = 0'), 'Possible rename old to next');
  assert.match(editor.describeChange('', 'function demo(name) {'), /signature/);
  assert.match(editor.describeChange('', 'import x from "x"'), /Import/);
  var prior = globalThis.fetch;
  async function generate(url, options) {
    assert.equal(url.href, 'http://localhost:11434/api/generate');
    var body = JSON.parse(options.body);
    assert.equal(body.prompt, 'before');
    assert.equal(body.suffix, 'after');
    assert.equal(body.tools, undefined);
    return Response.json({ response: 'middle', prompt_eval_count: 1, eval_count: 2 });
  }
  async function completion(baseUrl) {
    var config = { baseUrl, provider: 'ollama', model: 'fixture', maxTokens: 64 };
    for await (var chunk of ollama.completeSuffix(config, 'before', 'after', new AbortController().signal)) return chunk;
  }
  try {
    globalThis.fetch = generate;
    assert.equal((await completion('http://localhost:11434/v1')).content, 'middle');
    await assert.rejects(completion('https://example.com/v1'), /local Ollama/);
  } finally { globalThis.fetch = prior; }
}

test.test('cancelled queue chains cannot restart after a different turn', recovered);
test.test('doctor checks observed versions, configuration names and safe launch details', environment);
test.test('branch copies tool pairs and historical evidence without ownership', historical);
test.test('mixed batches count once and earlier failures decay', mixedBatch);

async function independent(t) {
  var root = await workspace(t);
  var source = { role: 'user', msgId: 'original', content: 'inspect', images: ['a'.repeat(80000)],
    attachments: [{ filename: 'report.pdf', file_data: 'b'.repeat(90000) }] };
  var original = (await blobs.externalizeToolMessageBlobs(root, source)).message;
  var copy = branch.prefix({ messages: [source] }, 0)[0];
  assert.notEqual(copy.attachments, source.attachments);
  var saved = (await blobs.externalizeToolMessageBlobs(root, copy)).message;
  for (var field of ['images', 'attachments']) {
    assert.notEqual(original.fieldRefs[field].hash, saved.fieldRefs[field].hash);
    await fs.unlink(path.join(blobs.resolveBlobsDir(root), original.fieldRefs[field].hash + '.txt'));
  }
  var restored = await blobs.hydrateToolMessageBlobs(root, saved);
  assert.deepEqual(restored.images, source.images);
  assert.deepEqual(restored.attachments, source.attachments);
}

async function scheduling() {
  var local = { baseUrl: 'http://localhost:11434/v1', model: 'first' };
  var second = { ...local, model: 'other' };
  var remote = { baseUrl: 'https://test.invalid/v1', model: 'first' };
  var active = capacity.start(local);
  assert.match(capacity.reason(second), /unknown/);
  assert.equal(capacity.reason(remote), '');
  assert.equal(capacity.reason({ ...second, autoResources: false }), '');
  active(true);
  capacity.observe(local, [{ name: 'first', size: 1700, size_vram: 700 }, { name: 'other', size: 900, size_vram: 0 }]);
  var release = capacity.start(local);
  assert.match(capacity.reason(second, 1800), /memory/);
  assert.equal(capacity.reason(second, 1900), '');
  release(true);
  var run = resources.create({});
  var occupied = await run.acquire(remote, 1);
  run.throttle(remote, 0);
  assert.match(capacity.reason(remote), /throttling/);
  occupied(1, false);
  var retry = await run.acquire(remote, 1);
  assert.ok(capacity.reason(remote));
  retry(1);
  assert.equal(capacity.reason(remote), '');
}

test.test('branch attachment bytes survive deletion of original sidecars', independent);
test.test('local memory observations and provider throttling coordinate independent tasks', scheduling);
test.test('change descriptions and local-only Ollama suffix requests', suffix);
