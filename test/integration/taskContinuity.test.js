// ==========================================
// TASK TREE, PERSISTENCE AND ACCEPTANCE CONTRACTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as mb from '../../src/extension/repository/settings/modelBehaviorStore.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';
import * as tr from '../../src/extension/manager/agent/taskRecord.js';
import * as we from '../../src/extension/manager/agent/workspaceEvidence.js';
import * as vl from '../../src/extension/manager/agent/verificationLedger.js';
import * as ml from '../../src/extension/manager/agent/mutationLedger.js';
import * as eo from '../../src/extension/manager/agent/executionOutcome.js';
import * as rq from '../../src/extension/manager/agent/taskRequirements.js';

async function persistence() {
  var saved;
  function get() {
    return saved;
  }
  async function update(key, value) {
    saved = value;
  }
  var host = { globalState: { get, update } };
  var config = { provider: 'test', model: 'private-name', baseUrl: 'https://local.invalid', apiKey: 'secret' };
  mb.initialize(host);
  mb.adjust(config, 1);
  mb.adjust(config, 1);
  await mb.flush();
  mb.initialize(host);
  at.equal(mb.score(config), 2);
  at.equal(mb.score({ ...config, baseUrl: 'https://other.invalid' }), 0);
  at.doesNotMatch(JSON.stringify(saved), /private-name|secret|local\.invalid/);
  await mb.reset();
  at.deepEqual(saved, []);
  mb.initialize();
}

async function capacity() {
  var budget = sb.create({ resourcePreset: 'economy', providerConcurrency: 1 });
  at.equal(budget.childLimit, 1);
  at.equal(sb.create({ resourcePreset: 'balanced' }).childLimit, 3);
  var provider = { provider: 'offline' };
  var release = await budget.acquire(provider, 12, true);
  var waiting = budget.acquire(provider, 14, false);
  at.equal(budget.requests, 1);
  release(8);
  var finish = await waiting;
  finish(9);
  at.equal(budget.tokens, 17);
  at.equal(budget.reserved, 0);
  var limited = sb.create({ taskTimeLimitSeconds: Number.MIN_VALUE });
  await at.rejects(limited.acquire(provider, 1), { code: 'TASK_LIMIT' });
  at.equal(limited.requests, 0);
  var cancelled = new AbortController();
  cancelled.abort();
  await at.rejects(budget.acquire(provider, 1, true, cancelled.signal), /stopped/);
}

function requirements() {
  var approval = { approvedObjective: 'Inspect fixture.txt and verify it contains ok.' };
  at.equal(rq.missing(approval, []).length, 1);
  approval.taskOperations = [{ tool: 'read_file', path: 'fixture.txt' }];
  at.equal(rq.missing(approval, []).length, 0);
  var ctx = { currentUserPrompt: 'Create a.js and b.js. Do not run tests.', executionBudget: sb.create({}) };
  ctx.executionBudget.workspaceRevision++;
  at.equal(rq.missing(ctx, []).length, 1);
  ctx.modifiedTargets = new Set(['data.js', 'b.js']);
  at.deepEqual(rq.missing(ctx, []), ['Missing observed change to a.js']);
  ctx.resumeObjective = 'Run unit and integration tests, lint and typecheck.';
  vl.record(ctx, 'run_terminal', { command: 'npm run test:unit' }, { exit_code: 0 }, 'succeeded', 'one');
  at.equal(rq.missing(ctx, vl.summarize(ctx).checks).length, 3);
  ctx.resumeObjective = 'Verify in the browser with no console errors and no horizontal overflow.';
  var assertion = { passed: true, id: 'page', checks: [{ kind: 'noErrors', status: 'passed' }] };
  vl.record(ctx, 'readPage', {}, { browserAssertion: assertion }, 'succeeded', 'page');
  at.deepEqual(rq.missing(ctx, vl.summarize(ctx).checks), ['Requested noOverflow check has no current passing result']);
}

async function resume() {
  var root = await fs.mkdtemp(pt.join(os.tmpdir(), 'cr-resume-'));
  try {
    var file = pt.join(root, 'a.js');
    await fs.writeFile(file, 'first');
    var parent = { executionBudget: sb.create({}), updatedPlan: '- [x] #1 Edit a.js' };
    await we.capture(parent, root, 'a.js');
    var child = { version: 1, operations: [{ callId: 'write', path: 'a.js', mutation: true, tool: 'edit_file' }] };
    ml.acceptDelivery(parent, 'child', child);
    ml.acceptDelivery(parent, 'child', child);
    at.equal(parent.taskOperations.length, 1);
    var report = eo.resolve(parent, 'example', { status: 'passed', issues: [] }, 1, false);
    var rows = [{ role: 'user', content: 'Edit a.js' }, { role: 'assistant', completionEvidence: report }];
    async function recover() {
      var ctx = { isContinuation: true, executionBudget: sb.create({}), failedMutations: [] };
      tr.restore(ctx, rows);
      await we.restore(ctx, root);
      return ctx;
    }
    var restored = await recover();
    var resumed = eo.resolve(restored, 'example', { status: 'passed', issues: [] }, 1, false);
    at.equal(resumed.operations[0].callId, 'child/write');
    at.equal(resumed.items[0].status, 'completed');
    await fs.writeFile(file, 'changed outside the agent');
    at.equal((await recover()).modifiedTargets, undefined);
    rows.pop();
    rows.push({ role: 'assistant', tool_calls: [
      { id: 'edit', function: { name: 'edit_file', arguments: { file_path: 'a.js' } } },
      { id: 'lint', function: { name: 'run_terminal', arguments: { command: 'npm run lint' } } }
    ] }, { role: 'tool', tool_call_id: 'edit', result: { success: false } },
    { role: 'tool', tool_call_id: 'lint', result: { success: true, exit_code: 0 } });
    var interrupted = await recover();
    at.equal(interrupted.failedMutations.length, 1);
    at.equal(vl.summarize(interrupted).checks[0].status, 'stale');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('model counters survive restart without retaining configuration', persistence);
ts.test('task tree admission queues, cancels and respects deadlines', capacity);
ts.test('compound requirements keep independent file, suite and browser obligations', requirements);
ts.test('child receipts survive restart only while the observed files still match', resume);
