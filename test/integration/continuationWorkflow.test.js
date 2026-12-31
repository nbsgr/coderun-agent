// ==========================================
// OFFLINE MULTI-PROVIDER WORKFLOW WITH REAL TOOL EXECUTION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as vs from 'vscode';
import * as ar from '../../src/extension/agents/orchestration/agent.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as cs from '../../src/extension/agents/config/constants.js';
import * as ft from '../../src/extension/providers/recovery/resolveFallbackTarget.js';
import * as pr from '../../src/extension/providers/recovery/projectContinuation.js';
import * as tr from '../../src/extension/manager/agent/taskRecord.js';
import * as we from '../../src/extension/manager/agent/workspaceEvidence.js';
import * as ps from '../../src/extension/tools/pathSecurity.js';
import * as ml from '../../src/extension/manager/agent/mutationLedger.js';
import * as pp from '../../src/extension/manager/agent/planProgressSync.js';
import * as eo from '../../src/extension/manager/agent/executionOutcome.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';

tl.registerAllTools();

var destination = { provider: 'ollama', apiType: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'fixture-target' };

function get(key, fallback) {
  if (key === cs.STORAGE_KEYS.PROVIDER_CONFIGS) return JSON.stringify({ ollama: destination });
  return fallback;
}

function inspect(key) {
  if (key === 'providerFallback') return { globalValue: 'automatic' };
  if (key === 'fallbackTargets') return { globalValue: [destination] };
}

async function workflow() {
  var folder = await fs.mkdtemp(pt.join(os.tmpdir(), 'cr-handoff-'));
  var previous = globalThis.fetch;
  var configuration = vs.workspace.getConfiguration;
  var context = { globalState: { get } };
  var requests = [];
  var reads = 0;
  function settings() {
    return { ...configuration(), inspect };
  }
  function receive(event) {
    if (event.type === 'tool_result' && event.tool === 'read_file') reads++;
  }
  function allow(name) {
    return name === 'read_file';
  }
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    var body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 2) return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
    var delta = { content: 'The file contains unique-content-21.' };
    if (requests.length === 1) {
      delta = { tool_calls: [{ id: 'single', index: 0, type: 'function', function: {
        name: 'read_file', arguments: '{"file_path":"fixture.txt"}'
      } }] };
    }
    var chunk = { choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    await fs.writeFile(pt.join(folder, 'fixture.txt'), 'unique-content-21');
    vs.workspace.getConfiguration = settings;
    globalThis.fetch = respond;
    var source = { provider: 'ollama', model: 'fixture-source', baseUrl: 'https://offline.invalid/v1', apiType: 'openai',
      enableTools: true, contextWindow: 32768, requestBudget: 3 };
    at.equal(await ft.resolve(context, { ...destination, baseUrl: 'https://elsewhere.invalid' }, source), undefined);
    var result = await ar.runAgent('Read fixture.txt', source, { workspace: folder, sessionId: 'handoff-test',
      extensionContext: context, sendEvent: receive, askPermission: allow, signal: new AbortController() });
    at.equal(requests.length, 3);
    at.equal(requests[2].model, destination.model);
    at.match(JSON.stringify(requests[2].messages), /unique-content-21/);
    at.equal(reads, 1);
    at.equal(result.completionEvidence.requests, 3);
    at.equal(result.done, true);
  } finally {
    globalThis.fetch = previous;
    vs.workspace.getConfiguration = configuration;
    await fs.rm(folder, { recursive: true, force: true });
  }
}

async function cleanup() {
  var workspace = await fs.mkdtemp(pt.join(os.tmpdir(), 'cleanup-'));
  var sandbox = pt.join(workspace, 'scratch');
  var target = '~/.coderun/sandbox/demo';
  var ctx = { executionBudget: sb.create({}) };
  var review = { status: 'passed', issues: [] };
  async function mutate(name, path) {
    await we.capture(ctx, workspace, path, name);
    var result = { success: true, existed: false, workspaceStamp: ctx.executionBudget.fileStamps.get(path) };
    ml.observe(ctx, name, { file_path: path }, result, name, true, true);
    ctx.executionBudget.workspaceRevision++;
  }
  try {
    ps.setCustomSandboxRoot(sandbox);
    await fs.mkdir(pt.join(sandbox, 'demo'), { recursive: true });
    await fs.mkdir(pt.join(workspace, 'demo'));
    await mutate('create_folder', target);
    await mutate('create_folder', 'demo');
    await fs.writeFile(pt.join(workspace, 'demo', 'page.html'), 'Submitted');
    await mutate('write_file', 'demo/page.html');
    var browserAssertion = { id: 'page', backend: 'vscodeLm', passed: true, checks: [{ kind: 'text', status: 'passed' }] };
    ml.observe(ctx, 'readPage', {}, { success: true, browserAssertion }, 'original', false, true);
    await fs.unlink(pt.join(workspace, 'demo', 'page.html'));
    await fs.rmdir(pt.join(workspace, 'demo'));
    await mutate('delete_folder', 'demo');
    await we.refresh(ctx, workspace);
    var result = eo.resolve(ctx, 'tour', review, 3, false);
    at.equal(result.verification.checks[0].beforeCleanup, true);
    at.equal(ctx.executionBudget.fileStamps.get('demo/page.html'), 'missing');
    at.equal(result.taskStatus, 'completed');
    var resumed = { executionBudget: sb.create({}) };
    pp.restoreEvidence(resumed, result);
    at.equal(eo.resolve(resumed, 'tour', review, 0, false).verification.passed, true);
    await fs.writeFile(pt.join(sandbox, 'demo', 'leftover'), 'unexpected');
    await we.refresh(ctx, workspace);
    var stale = eo.resolve(ctx, 'tour', review, 3, false);
    at.equal(stale.verification.checks[0].status, 'stale');
    at.equal(stale.verified, false);
  } finally {
    ps.setCustomSandboxRoot(null);
    await fs.rm(workspace, { recursive: true, force: true });
  }
}

ts.test('recursive cleanup preserves verified browser results across Continue', cleanup);

async function checklistRequests() {
  var previous = globalThis.fetch;
  var requests = [];
  var payloads = [];
  var initial = '- [ ] Inspect the clock';
  var final = '- [x] Inspect the clock';
  var calls = [['create_plan', { plan: initial }], ['get_current_datetime', {}], ['update_plan', { plan: final }]];
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    var call = calls[requests.length];
    payloads.push(options.body);
    requests.push(JSON.parse(options.body).messages[0].content);
    var delta = { content: 'Done.' };
    if (call) delta = { tool_calls: [{ id: 'step' + requests.length, index: 0, type: 'function',
      function: { name: call[0], arguments: JSON.stringify(call[1]) } }] };
    var chunk = { choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    globalThis.fetch = respond;
    await ar.runAgent('Inspect the clock', { ...destination, enableTools: true, contextWindow: 32768, requestBudget: 4 },
      { workspace: '', sessionId: 'checklist-wire', signal: new AbortController() });
    at.equal(requests.length, 4);
    for (var index of [1, 2, 3]) at.ok(requests[index].includes(index === 3 ? final : initial));
    var creation;
    for (var turn of [1, 2, 3]) {
      var record = JSON.parse(requests[turn].split('\n').at(-1));
      at.equal(record.checklist, turn === 3 ? final : initial);
      var messages = JSON.parse(payloads[turn]).messages;
      at.deepEqual(JSON.parse(messages[2].tool_calls[0].function.arguments), { plan: initial });
      at.equal(messages[3].tool_call_id, 'step1');
      at.equal(requests[turn].split('Use update_plan to update step statuses').length, 2);
      creation ||= record.create_plan;
      at.deepEqual(record.create_plan, creation);
      at.deepEqual(creation.input, { plan: initial });
      at.equal(creation.output.plan, initial);
      at.ok(creation.output.success && creation.output.plan_id && creation.output.message && creation.output.status);
    }
    var history = [
      { role: 'user', content: 'Inspect the clock' },
      { role: 'assistant', tool_calls: [{ id: 'step1', type: 'function', function: {
        name: 'create_plan', arguments: JSON.stringify(creation.input) } }] },
      { role: 'tool', tool_call_id: 'step1', tool_name: 'create_plan', content: initial, result: creation.output },
      { role: 'assistant', tool_calls: [{ id: 'step3', type: 'function', function: {
        name: 'update_plan', arguments: JSON.stringify({ plan: final }) } }] },
      { role: 'tool', tool_call_id: 'step3', tool_name: 'update_plan', content: final, result: { success: true, plan: final } },
      { role: 'assistant', content: 'Done.' }
    ];
    var options = { workspace: '', sessionId: 'checklist-wire', history, signal: new AbortController() };
    var config = { ...destination, enableTools: true, contextWindow: 32768 };
    await ar.runAgent('Explain the answer.', config, options);
    at.equal(requests.length, 5);
    at.ok(!payloads[4].includes(final));
    at.ok(!requests[4].includes('previousChecklist'));
    at.ok(!payloads[4].includes(initial));
    at.equal(history[4].result.plan, final);
    await ar.runAgent(null, config, { ...options, isContinuation: true });
    at.ok(requests[5].includes(final));
    at.deepEqual(JSON.parse(requests[5].split('\n').at(-1)).create_plan, creation);
    var compacted = { isContinuation: true, contextCompacted: true, executionBudget: sb.create({}) };
    tr.restore(compacted, [{ role: 'assistant', completionEvidence: { version: 1, createPlan: creation, checklist: final } }]);
    at.deepEqual(JSON.parse(tr.reminder(compacted).split('\n').at(-1)).create_plan, creation);
    var interrupted = { isContinuation: true, executionBudget: sb.create({}) };
    tr.restore(interrupted, [...history, { role: 'user', isSteering: true, content: 'Report only' }]);
    at.equal(interrupted.resumeObjective, 'Report only');
    at.deepEqual(interrupted.createPlan, creation);
    at.equal(interrupted.updatedPlan, final);
    history.push({ role: 'user', content: 'Another task' }, { role: 'assistant', content: 'Acknowledged.' });
    await ar.runAgent(null, config, { ...options, isContinuation: true });
    at.ok(!payloads[6].includes(final));
    var saved = final + '\n' + 'details'.repeat(600);
    var ctx = { isContinuation: true, executionBudget: sb.create({}) };
    tr.restore(ctx, [{ role: 'tool', tool_name: 'update_plan', result: { success: true, plan: saved } }]);
    at.equal(JSON.parse(tr.reminder(ctx).split('\n').at(-1)).checklist, saved);
  } finally {
    globalThis.fetch = previous;
  }
}

ts.test('provider receives the current checklist through completion and resume', checklistRequests);

function recovery() {
  var ctx = { isContinuation: true, failedMutations: [], executionBudget: sb.create({}) };
  var rows = [{ role: 'user', content: 'Record attendance' }, { role: 'assistant', thinking: 'private',
    tool_calls: [{ id: 'write', function: { name: 'mcp__school__submit', arguments: '{"id":1}' } }] },
  { role: 'tool', tool_call_id: 'write', result: { status: 'interrupted' } }];
  tr.restore(ctx, rows);
  at.equal(ctx.executionBudget.unknown.size, 1);
  at.match(tr.reminder(ctx), /unknown/);
  at.equal(pr.project(rows, 2)[1].thinking, undefined);
  at.equal(rows[1].thinking, 'private');
}

ts.test('approved quota handoff preserves the completed read exactly once', workflow);
ts.test('explicit continuation conservatively restores uncertain external actions', recovery);
