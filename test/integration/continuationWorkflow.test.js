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
    var update;
    for (var turn of [1, 2, 3]) {
      var record = JSON.parse(requests[turn].split('\n').at(-1));
      at.equal(record.checklist, turn === 3 ? final : initial);
      var messages = JSON.parse(payloads[turn]).messages;
      at.doesNotMatch(payloads[turn], /\$ref|Checklist history\.|ALWAYS cite|read exact figures/);
      at.match(requests[turn], /Per-tool invocation counts: create_plan=1/);
      at.equal(messages.length, turn === 1 ? 2 : 4);
      if (turn > 1) {
        at.equal(messages[2].tool_calls[0].id, 'step2');
        at.equal(messages[3].tool_call_id, 'step2');
      }
      at.equal(payloads[turn].split(initial).length, 2);
      at.equal(requests[turn].split('Use update_plan only when').length, turn === 3 ? 1 : 2);
      var output = record.create_plan;
      at.ok(output.success && output.plan_id && output.message && output.status_at_creation);
      at.equal(output.status, undefined);
      if (turn !== 3) {
        at.equal(record.status, 'active');
        at.equal(output.original_checklist, undefined);
        creation = pp.creation({ ...output, plan: initial, status: output.status_at_creation });
      } else {
        at.equal(record.status, 'completed');
        at.equal(output.original_checklist, initial);
        at.equal(payloads[turn].split(final).length, 2);
        at.equal(record.update_plan.all_tasks_completed, true);
        at.equal(record.update_plan.completed_tasks, 1);
        at.equal(record.update_plan.total_tasks, 1);
        update = pp.updateReceipt({ ...record.update_plan, plan: final });
      }
    }
    var history = [
      { role: 'user', content: 'Inspect the clock' },
      { role: 'assistant', tool_calls: [{ id: 'step1', type: 'function', function: {
        name: 'create_plan', arguments: JSON.stringify(creation.input) } }] },
      { role: 'tool', tool_call_id: 'step1', tool_name: 'create_plan', content: initial, result: creation.output },
      { role: 'assistant', tool_calls: [{ id: 'step3', type: 'function', function: {
        name: 'update_plan', arguments: JSON.stringify({ plan: final }) } }] },
      { role: 'tool', tool_call_id: 'step3', tool_name: 'update_plan', content: final, result: update.output },
      { role: 'assistant', content: 'Done.' }
    ];
    var options = { workspace: '', sessionId: 'checklist-wire', history, signal: new AbortController() };
    var config = { ...destination, enableTools: true, contextWindow: 32768 };
    await ar.runAgent('Explain the answer.', config, options);
    at.equal(requests.length, 5);
    at.ok(!payloads[4].includes(final));
    at.ok(!requests[4].includes('previousChecklist'));
    at.ok(!payloads[4].includes(initial));
    at.doesNotMatch(payloads[4], /Checklist history\.|step1|step3|\$ref/);
    at.equal(history[4].result.plan, final);
    await ar.runAgent(null, config, { ...options, isContinuation: true });
    at.ok(requests[5].includes(final));
    at.doesNotMatch(payloads[5], /Checklist history\.|step1|step3|\$ref/);
    var resumed = JSON.parse(requests[5].split('\n').at(-1));
    at.deepEqual(resumed, JSON.parse(requests[3].split('\n').at(-1)));
    at.doesNotMatch(requests[5], /Use update_plan only when/);
    var compacted = { isContinuation: true, contextCompacted: true, executionBudget: sb.create({}) };
    tr.restore(compacted, [{ role: 'assistant', completionEvidence: { version: 1, createPlan: creation, updatePlan: update, checklist: final } }]);
    at.deepEqual(JSON.parse(tr.reminder(compacted).split('\n').at(-1)), resumed);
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

async function compactedChecklist() {
  var previous = globalThis.fetch;
  var initial = '- [ ] Inspect the clock';
  var final = '- [x] Inspect the clock';
  var calls = [['create_plan', { plan: initial }], ['get_current_datetime', {}],
    ['update_plan', { plan: final }], ['get_current_datetime', {}]];
  var requests = [];
  var checkpoints = 0;
  function observe(event) {
    if (event.type === 'compactCheckpoint') checkpoints++;
  }
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    var call = calls[requests.length];
    requests.push(JSON.parse(options.body).messages);
    if (requests.length === 5) {
      return new Response(JSON.stringify({ error: { message: 'maximum context length is 24576 tokens' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    var delta = { content: 'Done.' };
    if (call) delta = { content: 'Fixture discussion. '.repeat(700), tool_calls: [{
      id: 'fold' + requests.length, index: 0, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) }
    }] };
    var chunk = { choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    globalThis.fetch = respond;
    await ar.runAgent('Inspect the clock', { ...destination, enableTools: true, contextWindow: 32768 },
      { workspace: '', sessionId: 'checklist-fold', signal: new AbortController(), sendEvent: observe });
    at.ok(checkpoints > 0);
    at.equal(requests.length, 6);
    var latest;
    for (var messages of requests.slice(3)) {
      for (var message of messages) if (message.role === 'user') at.equal(message.content, 'Inspect the clock');
      var record = JSON.parse(messages[0].content.split('\n').at(-1));
      at.doesNotMatch(JSON.stringify(messages), /\$ref|Checklist history\.|ALWAYS cite/);
      latest ||= record.update_plan;
      at.equal(record.status, 'completed');
      at.equal(record.checklist, final);
      at.equal(record.create_plan.original_checklist, initial);
      at.equal(record.update_plan.all_tasks_completed, true);
      at.deepEqual(record.update_plan, latest);
      at.equal(JSON.stringify(messages).split(final).length, 2);
      at.doesNotMatch(messages[0].content, /Use update_plan only when/);
    }
  } finally {
    globalThis.fetch = previous;
  }
}

ts.test('compaction and overflow retries preserve plan receipts without altering user text', compactedChecklist);

function mixedBatch() {
  var history = [
    { role: 'user', content: 'Inspect the clock' },
    { role: 'assistant', content: 'Checking now.', tool_calls: [
      { id: 'plan', function: { name: 'create_plan', arguments: '{"plan":"- [ ] Inspect"}' } },
      { id: 'clock', function: { name: 'get_current_datetime', arguments: '{}' } }
    ] },
    { role: 'tool', tool_call_id: 'clock', content: 'Time' },
    { role: 'tool', tool_call_id: 'plan', content: 'Created' },
    { role: 'assistant', content: 'Finished.', tool_calls: [{ id: 'update', function: { name: 'update_plan', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'update', content: 'Updated' }
  ];
  var original = structuredClone(history);
  var projected = tr.projectHistory(history);
  at.deepEqual(projected, [history[0], { ...history[1], tool_calls: [history[1].tool_calls[1]] },
    history[2], { role: 'assistant', content: 'Finished.' }]);
  at.deepEqual(history, original);
  at.equal(tr.projectHistory(projected), projected);
}

ts.test('planning exchanges leave other tool pairs, assistant text and stored history intact', mixedBatch);

function replacedChecklist() {
  var ctx = {};
  var original = '- [ ] 1 Read\n- [ ] 2 Report';
  var progress = '- [x] 1 Read\n- [ ] 2 Report';
  var replacement = '- [ ] 1 Check the build';
  pp.recordPlanUpdates(ctx, [
    { tool_name: 'create_plan', result: { success: true, plan: original, status: 'in_progress' } },
    { tool_name: 'update_plan', result: { success: true, plan: progress, all_tasks_completed: false, completed_tasks: 1, total_tasks: 2 } },
    { tool_name: 'update_plan', tool_call_id: 'bad', result: { success: false, message: 'Duplicate checklist ID' } }
  ]);
  var messages = [{ role: 'assistant', tool_calls: [{ id: 'bad', function: { name: 'update_plan', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'bad', content: 'Duplicate checklist ID' }];
  var projected = tr.projectRequest(messages, ctx);
  var record = JSON.parse(projected[0].content.split('\n').at(-1));
  at.equal(record.status, 'active');
  at.equal(record.checklist, progress);
  at.equal(record.update_plan.completed_tasks, 1);
  at.equal(projected.length, 1);
  at.equal(record.plan_error.message, 'Duplicate checklist ID');
  at.equal(record.plan_error.tool, 'update_plan');
  var resumed = { isContinuation: true, executionBudget: sb.create({}) };
  tr.restore(resumed, [{ role: 'assistant', completionEvidence: {
    version: 1, checklist: progress, createPlan: ctx.createPlan, updatePlan: ctx.updatePlan, planError: ctx.planError
  } }]);
  at.deepEqual(JSON.parse(tr.reminder(resumed).split('\n').at(-1)), record);
  pp.recordPlanUpdates(ctx, [{ tool_name: 'create_plan', result: { success: true, plan: replacement } }]);
  var fresh = JSON.parse(tr.reminder(ctx).split('\n').at(-1));
  at.equal(fresh.checklist, replacement);
  at.equal(fresh.update_plan, undefined);
  at.equal(fresh.plan_error, undefined);
  at.doesNotMatch(tr.reminder(ctx), /Read|Report/);
}

ts.test('failed updates preserve progress and a replacement plan clears earlier receipts', replacedChecklist);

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
