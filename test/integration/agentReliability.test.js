// ==========================================
// EXECUTION EVIDENCE AND WORKSPACE RECOVERY
// ==========================================
import * as ts from 'node:test';
import * as sc from '../benchmarks/scoreRuns.js';
import * as gc from '../../src/extension/manager/agent/guardedToolCall.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as at from 'node:assert/strict';
import * as vc from '../../src/extension/manager/agent/classifyVerificationCommand.js';
import * as vl from '../../src/extension/manager/agent/verificationLedger.js';
import * as ml from '../../src/extension/manager/agent/mutationLedger.js';
import * as eo from '../../src/extension/manager/agent/executionOutcome.js';
import * as pp from '../../src/extension/manager/agent/planProgressSync.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';
import * as tc from '../../src/extension/agents/prompt/toolContextBuilder.js';
import * as pg from '../../src/extension/manager/agent/progressSignature.js';
import * as mr from '../../src/extension/manager/mcp/mcpRecoveryService.js';
import * as rt from '../../src/extension/tools/registry/rankToolCandidates.js';
import * as ba from '../../src/extension/manager/browser/evaluateBrowserAssertion.js';
import * as pf from '../../src/extension/providers/recovery/classifyProviderFailure.js';
import * as mp from '../../src/extension/agents/prompt/modelProfile.js';

function classify() {
  for (var command of ['git checkout main', 'echo test', 'mkdir tests', 'cat test.js', 'npm install', 'npm test && echo done']) {
    at.equal(vc.classify('run_terminal', command), '', command);
  }
  for (var actual of ['npm.cmd test', 'python -m unittest', 'node --test', 'pnpm test', 'go test ./...', 'cargo test', 'dotnet test', 'mvn test']) {
    at.equal(vc.classify('run_terminal', actual), 'test', actual);
  }
  at.equal(vc.classify('run_terminal', 'npx tsc --noEmit'), 'types');
  at.equal(vc.classify('run_terminal', 'npm run build'), 'build');
  at.equal(vc.classify('run_terminal', 'npm run lint'), 'lint');
}

function checks() {
  var ctx = {};
  function check(command, exit) {
    vl.record(ctx, 'run_terminal', { command }, { exit_code: exit }, exit ? 'failed' : 'succeeded', 'run');
  }
  check('npm test', 1);
  check('npm run lint', 0);
  at.equal(vl.summarize(ctx).failed, true);
  check('npm test', 0);
  at.equal(vl.summarize(ctx).passed, true);
  vl.invalidate(ctx);
  at.equal(vl.summarize(ctx).checks[0].status, 'stale');
  check('npm test', undefined);
  at.equal(vl.summarize(ctx).passed, false);
  check('npm test', 0);
  at.equal(vl.summarize(ctx).passed, false);
  check('npm run lint', 0);
  at.equal(vl.summarize(ctx).passed, true);
  var restored = {};
  pp.restoreEvidence(restored, { version: 1, verification: vl.summarize(ctx) });
  at.equal(vl.summarize(restored).passed, false);
}

function plan() {
  var ctx = {};
  var review = eo.evaluateReview(ctx, { passed: true });
  function update(text) {
    pp.recordPlanUpdates(ctx, [{ tool_name: 'update_plan', result: { success: true, plan: text } }]);
  }
  update('- [ ] #1 Edit a.js\n- [ ] #2 Edit b.js');
  for (var name of ['spawn_subagent', 'wait_for_subagent', 'subagent_status']) {
    pp.recordPlanUpdates(ctx, [{ tool_name: name, result: { success: true, progress: 'completed' } }]);
  }
  at.equal(eo.resolve(ctx, 'plan', review, 0, false).outstanding, 2);
  update('- [x] #1 Edit a.js\n- [x] #2 Edit b.js');
  ml.observe(ctx, 'edit_file', { file_path: 'b.js' }, { success: true }, 'write', true, true);
  var result = eo.resolve(ctx, 'plan', review, 1, false);
  at.equal(result.outstanding, 0);
  at.equal(result.planComplete, false);
  at.equal(result.items[1].status, 'completed');
  at.equal(result.taskStatus, 'completed_unverified');
}

function outcomes() {
  var ctx = {};
  var args = { file_path: 'app.js', content: 'new' };
  var review = eo.evaluateReview(ctx, { passed: true });
  ml.observe(ctx, 'write_file', args, { success: false }, 'a', true, false);
  ml.observe(ctx, 'read_file', args, { success: true }, 'b', false, true);
  at.equal(eo.resolve(ctx, 'parent', review, 0, false).taskStatus, 'failed');
  ml.observe(ctx, 'write_file', args, { success: true }, 'c', true, true);
  at.equal(ml.unresolved(ctx).length, 0);
  var failure = { passed: false, issues: ['a.js bad', 'a.js bad', 'a.js broken'] };
  at.deepEqual(eo.evaluateReview(ctx, failure).issues, ['a.js bad', 'a.js broken']);
  var final = eo.evaluateReview(ctx, failure);
  at.equal(final.status, 'failed');
  at.deepEqual(eo.resolve(ctx, 'parent', final, 1, false).reviewFindings, final.issues);
  at.equal(eo.resolve(ctx, 'parent', final, 1, false).reviewPassed, false);
  at.equal(eo.resolve(ctx, 'parent', eo.evaluateReview(ctx), 1, false).verified, false);
}

function patchCorrection() {
  var edits = [{ find: 'before', replace: 'after' }];
  var args = { file_path: 'demo.txt', patches: [...edits, { find: '\n', replace: 'extra' }] };
  var ctx = {};
  var receipt = { success: true, workspaceStamp: '1.2.3.4.5' };
  ml.observe(ctx, 'patch_file', args, { success: false }, 'failed', true, false);
  var saved = ml.unresolved(ctx);
  at.equal(saved.length, 1);
  ctx = { failedMutations: structuredClone(saved) };
  ml.observe(ctx, 'patch_file', { ...args, patches: [{ find: 'before', replace: 'different' }] }, receipt, 'other', true, true);
  ml.observe(ctx, 'patch_file', { file_path: 'other.txt', patches: edits }, receipt, 'other-file', true, true);
  ml.observe(ctx, 'patch_file', { ...args, patches: edits }, { ...receipt, partial: true }, 'partial', true, true);
  at.equal(ml.unresolved(ctx).length, 1);
  ml.observe(ctx, 'patch_file', { ...args, patches: edits }, receipt, 'fixed', true, true);
  at.equal(ml.unresolved(ctx).length, 0);
  for (var refusal of [{ denied: true }, { rejected: true }, { unknownOutcome: true }]) {
    ml.observe(ctx, 'patch_file', args, { success: false, ...refusal }, 'blocked', true, false);
  }
  ml.observe(ctx, 'patch_file', { ...args, patches: edits }, receipt, 'retry', true, true);
  at.equal(ml.unresolved(ctx).length, 3);
}

ts.test('a verified corrected patch resolves only the same applicable edits', patchCorrection);

function loops() {
  var ctx = {};
  for (var file of ['a', 'b', 'c']) {
    for (var name of ['read_file', 'edit_file']) {
      at.equal(tc.checkLoopHygiene(ctx, name, { file_path: file }, {}, 'ok'), null);
    }
  }
  for (var index = 0; index < 3; index++) tc.checkLoopHygiene(ctx, 'read_file', { file_path: 'c' }, {}, 'same');
  at.equal(pg.stalled(ctx.consecutiveToolInvocations, pg.operation('read_file', { file_path: 'c' })), true);
  tc.checkLoopHygiene(ctx, 'wait_for_subagent', {}, {}, 'pending');
  at.equal(ctx.consecutiveToolInvocations.length, 0);
}

async function external() {
  var attempts = 0;
  function callTool() {
    attempts++;
    throw new Error('socket hang up');
  }
  await at.rejects(mr.callMcpToolWithRecovery({ callTool }, 'server', 'submit', {}), { unknownOutcome: true });
  at.equal(attempts, 1);
}

function discovery() {
  var tools = [];
  for (var name of ['search_files', 'readPage', 'query_database', 'git_status', 'http_request']) tools.push({ function: { name } });
  at.equal(rt.rank(tools, 'inspect UI DOM')[0].function.name, 'readPage');
  at.equal(rt.rank(tools, 'SQL DB')[0].function.name, 'query_database');
  at.equal(rt.rank(tools, 'Git')[0].function.name, 'git_status');
  at.equal(rt.rank(tools, 'API')[0].function.name, 'http_request');
  at.equal(rt.rank(tools, 'unrelatedtext').length, 0);
}

function budget() {
  var shared = sb.create({ tokenBudget: 100, requestBudget: 3, providerConcurrency: 1 });
  var release = shared.reserve({ provider: 'local' }, 40, true);
  function concurrent() {
    shared.reserve({ provider: 'local' }, 10, true);
  }
  at.throws(concurrent, /concurrency/);
  release(32);
  release(40);
  at.equal(shared.tokens, 32);
  shared.reserve({ provider: 'other' }, 20, true)(20);
  at.throws(concurrent, /request budget/);
  shared.reserve({ provider: 'local' }, 35, false)(30);
  at.equal(shared.reserved, 0);
}

function providers() {
  at.equal(pf.classify({ status: 401 }), undefined);
  at.equal(pf.classify({ status: 429, headers: { 'Retry-After': '5' } }).delay, 5000);
  at.equal(pf.classify({ status: 402 }).reason, 'quota exhausted');
  var config = { provider: 'mock', model: 'weak' };
  mp.observe(config, false, 'missing required argument');
  mp.observe(config, false, 'tool not found');
  at.equal(config.resolvedProfile, 'lightweight');
}

function browser() {
  var data = { backend: 'cdp', pageId: 'a', observedUrl: 'http://localhost', bodyText: 'Logged in', viewport: 340, contentWidth: 380 };
  at.equal(ba.evaluate(data, [{ kind: 'text', expected: 'Logged in' }]).passed, true);
  at.equal(ba.evaluate(data, [{ kind: 'noOverflow' }]).status, 'failed');
  at.equal(ba.evaluate({ backend: 'http' }, [{ kind: 'text', expected: 'Logged in' }]).status, 'unavailable');
}

function integratedChecks() {
  var data = { backend: 'vscodeLm', pageId: 'shared', bodyText: 'Submitted' };
  var expected = [{ kind: 'text', expected: 'Submitted' }, { kind: 'noOverflow' }, { kind: 'noErrors' }, { kind: 'noFailedRequests' }];
  var mixed = ba.evaluate(data, expected);
  at.equal(mixed.status, 'partial');
  at.equal(mixed.passed, false);
  at.equal(ba.evaluate(data, expected.slice(1)).status, 'unavailable');
  at.equal(ba.evaluate({ ...data, bodyText: '' }, expected).status, 'failed');
  at.equal(ba.evaluate({ ...data, bodyText: '', truncated: true }, expected).status, 'unavailable');
  at.equal(ba.evaluate(data, [expected[0], { kind: 'title', expected: 'Page' }]).status, 'unavailable');
  var result = { success: true, browserAssertion: mixed };
  var ctx = { currentUserPrompt: 'Demonstrate browser form filling', executionBudget: sb.create({}) };
  function mutation(tool, target, stamp) {
    var args = tool.endsWith('folder') ? { folder_path: target } : { file_path: target };
    ctx.executionBudget.fileStamps.set(target, stamp);
    ml.observe(ctx, tool, args, { success: true, existed: false, workspaceStamp: stamp }, tool, true, true);
    ctx.executionBudget.workspaceRevision++;
  }
  mutation('create_folder', 'demo', 'directory');
  mutation('write_file', 'demo/index.html', '123');
  ml.observe(ctx, 'readPage', {}, result, 'page', false, true);
  mutation('delete_file', 'demo/index.html', 'missing');
  at.equal(vl.summarize(ctx).passed, false);
  mutation('delete_folder', 'demo', 'missing');
  var evidence = eo.resolve(ctx, 'demo', { status: 'passed', issues: [] }, 2, false);
  at.equal(evidence.taskStatus, 'completed');
  var page = evidence.verification.checks[0];
  at.equal(page.beforeCleanup, true);
  at.deepEqual(page.assertions, ['text']);
  at.deepEqual(page.unavailable, ['noOverflow', 'noErrors', 'noFailedRequests']);
  ctx.mutations[0].createdFolder = false;
  at.equal(vl.summarize(ctx).passed, false);
  ctx.mutations[0].createdFolder = true;
  vl.invalidate(ctx);
  at.equal(vl.summarize(ctx).passed, false);
  for (var prompt of ['Check console errors', 'Verify no horizontal overflow', 'Confirm no failed requests']) {
    var explicit = { currentUserPrompt: prompt };
    ml.observe(explicit, 'readPage', {}, result, 'page', false, true);
    at.equal(vl.summarize(explicit).passed, false);
  }
}

ts.test('integrated browser distinguishes optional diagnostics, requested checks and verified cleanup', integratedChecks);

function requirementCoverage() {
  var ctx = { currentUserPrompt: 'Run all tests and lint' };
  var review = eo.evaluateReview(ctx, { passed: true });
  at.equal(eo.resolve(ctx, 'requirements', review, 0, false).outstanding, 2);
  vl.record(ctx, 'run_terminal', { command: 'npm test' }, { exit_code: 0 }, 'succeeded', 'tests');
  at.equal(eo.resolve(ctx, 'requirements', review, 0, false).outstanding, 1);
  vl.record(ctx, 'run_terminal', { command: 'npm run lint' }, { exit_code: 0 }, 'succeeded', 'lint');
  at.equal(eo.resolve(ctx, 'requirements', review, 0, false).verified, true);
  ctx.currentUserPrompt = 'Build an application';
  at.equal(eo.resolve(ctx, 'requirements', review, 0, false).taskStatus, 'partial');
}

async function suppress() {
  tl.registerAllTools();
  var ctx = { executionBudget: sb.create({}) };
  var args = { file_path: 'example.txt' };
  var call = { id: 'duplicate', function: { name: 'read_file', arguments: args } };
  for (var index = 0; index < 3; index++) tc.checkLoopHygiene(ctx, 'read_file', args, {}, 'identical');
  function receive(event) {
    at.equal(event.success, false);
  }
  var result = await gc.executeSingleToolCall('.', 'suppression', 4, receive, null, '', [], ctx, call);
  at.match(result.formattedResult, /Duplicate suppressed/);
  at.equal(ctx.stallCount, 1);
}

function score() {
  var row = { fixture: 'B02', model: 'model', agent: 'agent', permissions: 'read', budget: '10',
    requests: 3, inputTokens: 500, outputTokens: 200, required: 2, passed: 2, elapsedMs: 30,
    duplicates: 0, toolCalls: 2, interventions: 0, claimedComplete: true };
  var groups = sc.compare([row, { ...row, duplicates: 1 }, { ...row, model: 'other' }]);
  at.equal(groups.length, 2);
  at.equal(groups[0].incorrectClaims, 1);
  at.equal(groups[0].completed, 1);
  at.equal(groups[0].tokens, 1400);
}

ts.test('independent acceptance checks and missing implementation evidence', requirementCoverage);
ts.test('duplicate tool operation is intercepted before dispatch', suppress);
ts.test('benchmark summaries separate models and reject duplicate outcomes', score);
ts.test('CR04 recognize only supported check invocations', classify);
ts.test('CR05 CR06 independent verification and stale evidence', checks);
ts.test('CR01 CR02 only explicit updates advance the checklist independently of checks', plan);
ts.test('CR03 CR07 CR08 parent failure, review diagnostics and unavailable review', outcomes);
ts.test('CR09 CR13 productive alternation and repeated observations', loops);
ts.test('CR10 lost MCP mutation response stays uncertain', external);
ts.test('CR11 CR12 rank short and multiword tool queries', discovery);
ts.test('child reservations protect parent budget and settle once', budget);
ts.test('provider cooldown and observed tool failures', providers);
ts.test('browser assertions require rendered evidence', browser);
