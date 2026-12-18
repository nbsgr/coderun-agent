// ==========================================
// EXECUTION TRACE AND PLANNING TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';
import * as verificationManager from '../../src/extension/execution/verificationManager.js';
import * as recoveryEngine from '../../src/extension/execution/recoveryEngine.js';
import * as runtime from '../../src/extension/agents/state/runtime.js';
import * as agentState from '../../src/extension/agents/state/agentState.js';
import * as planningManager from '../../src/extension/context/planning/planningManager.js';
import * as terminalManager from '../../src/extension/tools/terminalManager.js';
import * as permissions from '../../src/extension/tools/permissions.js';
import * as ce112 from '../../src/extension/agents/prompt/contextEngine.js';
import * as bs112 from '../../src/extension/manager/browser/browserState.js';
import * as pb112 from '../../src/extension/manager/agent/partitionToolBatch.js';
import * as cs112 from '../../src/extension/tools/registry/compactToolSchema.js';
import { ensureToolsRegistered } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runExecutionAndPlanningTests(ctx) {
  var testDir = ctx.testDir;
  // 13. Verification Handles 0-Results and Silent Operations Correctly
  console.log('--- TEST 13: Verification Engine Edge Case Robustness ---');
  var vSearch = await verificationManager.verifyStep({ success: true, results: [] }, { action: 'search_files' }, 'D:/cline-ollama');
  assert.strictEqual(vSearch.verified, true);

  var vReadEmpty = await verificationManager.verifyStep({ success: true, content: '' }, { action: 'read_file' }, 'D:/cline-ollama');
  assert.strictEqual(vReadEmpty.verified, true);

  var vSilentCmd = await verificationManager.verifyStep({ success: true, exitCode: 0, stdout: '' }, { action: 'run_terminal' }, 'D:/cline-ollama');
  assert.strictEqual(vSilentCmd.verified, true);
  console.log('✓ Vector 13 Passed: Verification heuristics treat valid empty operations as successful.');


  // 14. Recovery Engine Policy Cap & Delegated LLM Execution
  console.log('--- TEST 14: Recovery Engine Policy Cap & LLM Delegation ---');
  var diag = await recoveryEngine.diagnoseAndRecover('read_file', "Cannot find module 'lodash'", { sessionId: 'sess_rec', activeTaskId: 'task_rec' });
  assert.strictEqual(diag.action, 'llm_resolve_dependency');
  assert.strictEqual(diag.detectedModule, 'lodash');

  var diagMax = await recoveryEngine.diagnoseAndRecover('read_file', "Cannot find module 'lodash'", { sessionId: 'sess_rec', activeTaskId: 'task_rec' });
  assert.strictEqual(diagMax.action, 'ask_user', 'Exceeding max retry limit passes error back to user');
  console.log('✓ Vector 14 Passed: Recovery engine enforces 1-retry cap and delegates to LLM.');


  // 15. Plan Status Normalization & Strict State Validation
  console.log('--- TEST 15: Plan Status Normalization (in_progress -> active) ---');
  var planTest = {
    id: 'plan_norm_test',
    goal: 'Test Plan Normalization',
    phases: [{
      name: 'Phase 1',
      tasks: [
        { id: 'task_1', description: 'Task 1', status: 'pending' },
        { id: 'task_2', description: 'Task 2', status: 'pending' }
      ]
    }]
  };
  runtime.registerPlan(planTest);
  runtime.setCurrentPlan(planTest, 'sess_norm');

  var updateRes = planningManager.updateTaskStatus(planTest.id, 'task_1', 'in_progress', null, 'sess_norm');
  assert.strictEqual(updateRes.success, true);
  assert.strictEqual(planTest.phases[0].tasks[0].status, 'active', 'in_progress must normalize to active');

  var invalidRes = planningManager.updateTaskStatus(planTest.id, 'task_2', 'banana_invalid_status', null, 'sess_norm');
  assert.strictEqual(invalidRes.success, false, 'Invalid task status must be rejected');
  console.log('✓ Vector 15 Passed: Plan status normalized and invalid states strictly rejected.');


  // 20. Extended Python Environment Detection & Safe Retries
  console.log('--- TEST 20: Python Environment Detection & Safe Retries ---');
  var uvDir = path.join(testDir, 'uv_project');
  fs.mkdirSync(uvDir, { recursive: true });
  fs.writeFileSync(path.join(uvDir, 'uv.lock'), '', 'utf-8');

  var pyDiag = await recoveryEngine.diagnoseAndRecover('read_file', 'No module named requests', { workspace: uvDir, sessionId: 'sess_uv' });
  assert.strictEqual(pyDiag.action, 'llm_resolve_dependency');
  assert.strictEqual(pyDiag.environmentInfo.type, 'uv', 'Detected uv environment from uv.lock');

  var nonIdempotentDiag = await recoveryEngine.diagnoseAndRecover('delete_file', 'EPERM: operation not permitted', { workspace: uvDir, sessionId: 'sess_non_idem' });
  assert.strictEqual(nonIdempotentDiag.action, 'ask_user', 'Non-idempotent tool failure delegates to model/user instead of blindly retrying');
  console.log('✓ Vector 20 Passed: Extended environment detection and safe non-idempotent retry policy verified.');


  // 21. Runtime Session Plan Counting & Event Payload Verification
  console.log('--- TEST 21: Runtime Session Plan Counting & Event Payload ---');
  var sessPlanCountBefore = runtime.planCount('sess_plan_test');
  assert.strictEqual(sessPlanCountBefore, 0);

  var customPlan = {
    id: 'custom_plan_1',
    sessionId: 'sess_plan_test',
    goal: 'Session Plan Test',
    phases: [{ name: 'Phase 1', tasks: [] }]
  };
  runtime.registerPlan(customPlan);
  var sessPlanCountAfter = runtime.planCount('sess_plan_test');
  assert.strictEqual(sessPlanCountAfter, 1, 'planCount(sessionId) correctly counts plans for session');
  console.log('✓ Vector 21 Passed: Runtime planCount is session-aware.');


  // 25. Verification Lifecycle State Check
  console.log('--- TEST 25: Terminal Lifecycle Verification ---');
  var runningStepResult = {
    status: 'running',
    exitCode: null,
    success: true,
    output: 'Compilation in progress...'
  };
  var runningVerification = await verificationManager.verifyStep(runningStepResult, { action: 'run_terminal' }, testDir);
  assert.strictEqual(runningVerification.verified, false, 'Running/in-progress commands must not pass verification prematurely');

  var completedStepResult = {
    status: 'completed',
    exitCode: 0,
    success: true,
    output: 'Build successful.'
  };
  var completedVerification = await verificationManager.verifyStep(completedStepResult, { action: 'run_terminal' }, testDir);
  assert.strictEqual(completedVerification.verified, true, 'Completed command with code 0 passes verification');
  console.log('✓ Vector 25 Passed: Verification engine enforces execution lifecycle completion.');


  // 27. Complete Session Teardown
  console.log('--- TEST 27: Complete Session Teardown ---');
  var teardownSessionId = 'sess_teardown_test';
  runtime.registerPlan({ id: 'plan_td_1', sessionId: teardownSessionId, goal: 'Teardown test', phases: [] });
  permissions.setAlwaysDecision('run_terminal', 'allow', teardownSessionId);
  assert.strictEqual(runtime.planCount(teardownSessionId), 1);
  assert.strictEqual(permissions.getAlwaysDecision('run_terminal', teardownSessionId), 'allow');

  runtime.disposeSession(teardownSessionId);
  assert.strictEqual(runtime.planCount(teardownSessionId), 0, 'Plans cleared on session dispose');
  assert.strictEqual(permissions.getAlwaysDecision('run_terminal', teardownSessionId), null, 'Permissions cleared on session dispose');
  console.log('✓ Vector 27 Passed: Complete session teardown empties all session-scoped stores.');


  // 33. Completed Background Task Output Status
  console.log('--- TEST 33: Completed Background Task Output Status ---');
  var bgSess = terminalManager.getSession('session_bg_test');
  bgSess.backgroundTasks['bg_1'] = {
    id: 'bg_1',
    command: 'echo done',
    status: 'completed',
    startedAt: Date.now() - 1000,
    endedAt: Date.now(),
    childProcess: null
  };
  var bgOutputCheck = await terminalManager.checkTerminalOutput('session_bg_test');
  assert.strictEqual(bgOutputCheck.status, 'completed', 'Completed background tasks do not hold session in active state');
  console.log('✓ Vector 33 Passed: Completed background tasks correctly report status: completed.');


  // 41. Max Iterations and Continuation State Lifecycle
  console.log('--- TEST 41: Max Iterations and Continuation State Lifecycle ---');
  var stateSessionId = 'session_state_lifecycle_41';
  agentState.reset(stateSessionId);
  agentState.transition('thinking', stateSessionId);
  agentState.transition('executing', stateSessionId);
  agentState.transition('max_iterations', stateSessionId);
  assert.strictEqual(agentState.isTerminal(stateSessionId), true, 'max_iterations is recognized as a terminal state');
  assert.strictEqual(agentState.getState(stateSessionId), 'max_iterations');

  // Test continuation from max_iterations
  agentState.transition('thinking', stateSessionId);
  assert.strictEqual(agentState.getState(stateSessionId), 'thinking', 'State machine cleanly resumes thinking from max_iterations on continuation');

  // Verify invalid transition throws StateError and is NOT silently reset
  agentState.transition('completed', stateSessionId);
  assert.throws(function testInvalidTransition() {
    agentState.transitionWithTrace('executing', stateSessionId, null);
  }, /Invalid state transition/);
  assert.strictEqual(agentState.getState(stateSessionId), 'completed', 'State machine preserves terminal state without silent reset');

  console.log('✓ Vector 41 Passed: State machine transitions cleanly support max_iterations and continuation.');


  // --- TEST 97: Atomic Serialized Trace Saving, Disk History Preservation & .corrupt Backup ---
  console.log('\n--- TEST 97: Atomic Serialized Trace Saving, Disk History Preservation & .corrupt Backup ---');

  var traceDir97 = fs.mkdtempSync(path.join(ctx.rootDir, 'trace97-'));
  var ts97 = Date.now();
  var sess97 = 'session_atomic_97_' + ts97;
  var corruptSess97 = 'session_corrupt_97_' + ts97;
  var homeTracesDir97 = path.join((await import('os')).default.homedir(), '.coderun', 'traces');
  try {
    // 1. Seed a completed historical run to disk, then wipe it from in-memory maps
    executionTrace.startRun(sess97, 'run_old_disk_97', 'Historical disk trace', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(sess97, 'completed');
    var seededPath97 = await executionTrace.saveTraceToDisk(traceDir97, sess97);
    executionTrace.clearTraces(sess97);

    // 2. Start a fresh run in memory and fire concurrent un-awaited saves
    executionTrace.startRun(sess97, 'run_live_97', 'Concurrent active run', {}, 'qwen3', 'ollama');
    var unawaitedBurst97 = [];
    for (var b97 = 0; b97 < 12; b97++) {
      executionTrace.recordToolCall(sess97, b97 + 1, {
        name: 'read_file',
        arguments: { path: 'mod_' + b97 + '.js' },
        output: 'ok_' + 'y'.repeat(120),
        durationMs: 2
      });
      unawaitedBurst97.push(executionTrace.saveTraceToDisk(traceDir97, sess97));
    }
    executionTrace.finishRun(sess97, 'completed');
    unawaitedBurst97.push(executionTrace.saveTraceToDisk(traceDir97, sess97));
    await Promise.all(unawaitedBurst97);

    var loaded97 = await executionTrace.loadTracesFromDisk(traceDir97, sess97);
    assert.strictEqual(loaded97.length, 2, 'Disk-only run preserved alongside merged active run across concurrent burst');
    assert.ok(loaded97.some(function hasOld97(r) { return r.id === 'run_old_disk_97'; }), 'Historical disk trace intact');
    assert.ok(loaded97.some(function hasNew97(r) { return r.id === 'run_live_97' && r.status === 'completed'; }), 'Active burst trace intact with completed status');

    var tracesSubdir97 = path.dirname(seededPath97);
    var leftTmp97 = fs.readdirSync(tracesSubdir97).filter(function isTmp97(n) { return n.indexOf('.tmp.') !== -1; });
    assert.strictEqual(leftTmp97.length, 0, 'Zero leftover temp files remain after atomic rename');

    // 3. Corrupt existing trace file gets preserved as .corrupt-<timestamp> instead of silent overwrite
    executionTrace.startRun(corruptSess97, 'run_seed_corrupt_97', 'Seed', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(corruptSess97, 'completed');
    var corruptPath97 = await executionTrace.saveTraceToDisk(traceDir97, corruptSess97);
    executionTrace.clearTraces(corruptSess97);
    fs.writeFileSync(corruptPath97, '{"broken":', 'utf-8');

    executionTrace.startRun(corruptSess97, 'run_recovery_97', 'Recover cleanly', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(corruptSess97, 'completed');
    await executionTrace.saveTraceToDisk(traceDir97, corruptSess97);

    var corruptBase97 = path.basename(corruptPath97);
    var corruptBackups97 = fs.readdirSync(tracesSubdir97).filter(function isBackup97(n) {
      return n.indexOf(corruptBase97 + '.corrupt-') === 0;
    });
    assert.strictEqual(corruptBackups97.length, 1, 'Corrupt trace backed up with .corrupt-<timestamp> before rewriting');
    var execTraceSrc97 = readContractSource('src/extension/manager/traces');
    assert.strictEqual(execTraceSrc97.includes('=>') || /\bclass\s+/.test(execTraceSrc97) || execTraceSrc97.includes('.bind('), false, 'manager/traces obeys strict coding style rules');

    // Clean up matching test artifacts from user home fallback trace dir
    if (fs.existsSync(homeTracesDir97)) {
      var homeFiles97 = fs.readdirSync(homeTracesDir97);
      for (var hi97 = 0; hi97 < homeFiles97.length; hi97++) {
        if (homeFiles97[hi97].indexOf('trace_session_atomic_97_' + ts97) === 0 || homeFiles97[hi97].indexOf('trace_session_corrupt_97_' + ts97) === 0) {
          fs.rmSync(path.join(homeTracesDir97, homeFiles97[hi97]), { force: true });
        }
      }
    }
  } finally {
    fs.rmSync(traceDir97, { recursive: true, force: true });
  }

  console.log('✓ Vector 97 Passed: Atomic serialized trace saving, disk history preservation & .corrupt backup verified.');


  // ============================================================================
  console.log('\n--- Running Vector 103: Batch 4 Agents, Context, Compaction & Execution ---');
  var compactionMgr103 = await import('../../src/extension/context/session/compactionManager.js');
  var subagentTypes103 = await import('../../src/extension/agents/subagents/subagentTypes.js');
  var eventsMod103 = await import('../../src/extension/agents/state/events.js');
  var wsIntel103 = await import('../../src/extension/context/workspace/workspaceIntelligence.js');
  var learnMgr103 = await import('../../src/extension/context/workspace/learningManager.js');
  var timelineMgr103 = await import('../../src/extension/execution/timelineManager.js');
  var reviewEng103 = await import('../../src/extension/execution/reviewEngine.js');
  var recoveryEng103 = await import('../../src/extension/execution/recoveryEngine.js');
  var goalTracker103 = await import('../../src/extension/context/session/goalTracker.js');
  var obsEng103 = await import('../../src/extension/execution/observationEngine.js');
  var execTrace103 = await import('../../src/extension/execution/executionTrace.js');
  var pk103 = await import('../../src/extension/context/knowledge/projectKnowledge.js');

  // 1. Compaction: incremental shouldAutoCompact & failed plan emoji + multi-<think> stripping
  var failedPlanLog103 = compactionMgr103.compactToolResult('create_plan', { result: { success: false } });
  assert.ok(failedPlanLog103.includes('❌'), 'Failed plan tool log emits failure indicator');
  var cp103 = compactionMgr103.buildCompactCheckpoint([
    { role: 'user', content: 'Fix bug' },
    { role: 'assistant', content: '<think>part1</think> middle <think>part2</think> final answer' }
  ], 1, null);
  assert.ok(!cp103.responseSummary.includes('part1') && !cp103.responseSummary.includes('part2') && cp103.responseSummary.includes('final answer'), 'Strips multiple think blocks cleanly from responseSummary');
  assert.ok(cp103.thinkingSummary.includes('part1') && cp103.thinkingSummary.includes('part2'), 'Preserves multiple think blocks in thinkingSummary');
  var hist103 = [];
  for (var t103 = 0; t103 < 10; t103++) {
    hist103.push({ role: 'user', content: 'Turn ' + t103 });
    hist103.push({ role: 'assistant', content: 'Reply ' + t103 });
  }
  assert.strictEqual(compactionMgr103.shouldAutoCompact(hist103, null), true, 'shouldAutoCompact triggers above turn threshold');
  var histAfterCp103 = [
    { role: 'user', content: '## COMPACTED CONTEXT CHECKPOINT (Turns 1-10)\nSummary' },
    { role: 'user', content: 'short follow up' },
    { role: 'assistant', content: 'ok' }
  ];
  assert.strictEqual(compactionMgr103.shouldAutoCompact(histAfterCp103, null), false, 'shouldAutoCompact avoids loop right after checkpoint message');

  // 2. subagentTypes: rootSessionId preservation & events.once unsubscribe
  var subDef103 = subagentTypes103.createSubagentIdentity({
    id: 'sub_103',
    parentSessionId: 'parent_103',
    rootSessionId: 'root_orig_103',
    task: 'Audit'
  });
  assert.strictEqual(subDef103.rootSessionId, 'root_orig_103', 'createSubagentIdentity preserves explicit rootSessionId');
  var onceCalls103 = 0;
  function onceHandler103() {
    onceCalls103++;
  }
  var unsub103 = eventsMod103.once('vector103:evt', onceHandler103);
  if (typeof unsub103 === 'function') unsub103();
  eventsMod103.emit('vector103:evt', { ok: true });
  assert.strictEqual(onceCalls103, 0, 'events.once returned unsubscribe cancels listener before fire');

  // 3. gitIntelligence: preserves leading space on first modified line (" M file.js")
  var gitSrc103 = fs.readFileSync(path.resolve('src/extension/context/workspace/gitIntelligence.js'), 'utf-8');
  assert.ok(gitSrc103.includes('preserveLeadingWhitespace') && gitSrc103.includes("runGit(['status', '--porcelain'], cwd, true)"), 'gitIntelligence preserves leading XY column whitespace in status lines');

  // 4. workspaceIntelligence & learningManager non-string getSetting + timelineManager.clearTimeline
  await pk103.setSetting('workspace_meta', { languages: ['javascript'], frameworks: ['vscode'] });
  var wsMeta103 = wsIntel103.formatForPrompt();
  assert.ok(typeof wsMeta103 === 'string', 'workspaceIntelligence handles non-string getSetting values without crash');
  await pk103.setSetting('learning_data', { patterns: { preferredTab: 2 }, commandFreq: { 'npm test': 3 } });
  var learnCtx103 = learnMgr103.getLearningContext();
  assert.ok(typeof learnCtx103 === 'string', 'learningManager handles parsed object from getSetting cleanly');
  timelineMgr103.addEvent('tool', 't1', 'sess_tl_103');
  timelineMgr103.clearTimeline('sess_tl_103');
  var tlAfterClear103 = timelineMgr103.getRecent(10, 'sess_tl_103');
  assert.strictEqual(tlAfterClear103.length, 0, 'timelineManager.clearTimeline empties cached and persisted timeline');

  // 5. reviewEngine warnings vs issues & recoveryEngine original casing
  var osMod103 = await import('os');
  var tmpReviewDir103 = fs.mkdtempSync(path.join(osMod103.tmpdir(), 'coderun-v103-'));
  try {
    var revFile103 = path.join(tmpReviewDir103, 'sample.js');
    fs.writeFileSync(revFile103, 'export function demo103() {\n  console.log("debug");\n  return 1;\n}\n', 'utf-8');
    var revOut103 = await reviewEng103.reviewChanges(tmpReviewDir103, ['sample.js']);
    assert.strictEqual(revOut103.passed, true, 'console.log in sample file is a warning, not a failing issue');
    assert.strictEqual(revOut103.issues.length, 0, 'No blocking issues emitted for console.log warning');
    assert.ok(Array.isArray(revOut103.warnings) && revOut103.warnings.length === 1, 'reviewChanges returns console.log in warnings array');
  } finally {
    fs.rmSync(tmpReviewDir103, { recursive: true, force: true });
  }
  var recOut103 = await recoveryEng103.diagnoseAndRecover('run_terminal', "Cannot find module '@MyOrg/CamelPkg'", { sessionId: 'sess_rec_103' });
  assert.strictEqual(recOut103.detectedModule, '@MyOrg/CamelPkg', 'recoveryEngine preserves scoped mixed-case module name');

  // 6. goalTracker active 'in_progress' & all-completed non-empty status
  var runtimeMod103 = await import('../../src/extension/agents/state/runtime.js');
  var planGt103 = {
    id: 'plan_gt_103',
    goal: 'Parent task',
    status: 'active',
    phases: [{ order: 1, name: 'Phase 1', tasks: [{ id: 't1_1', description: 'Step 1', status: 'in_progress' }] }]
  };
  runtimeMod103.setCurrentPlan(planGt103, 'sess_gt_103');
  var activeStatus103 = goalTracker103.getStatusReport('sess_gt_103');
  assert.ok(activeStatus103.includes('Step 1') && activeStatus103.includes('in_progress'), 'goalTracker surfaces in_progress subgoals');
  planGt103.phases[0].tasks[0].status = 'completed';
  var doneStatus103 = goalTracker103.getStatusReport('sess_gt_103');
  assert.ok(doneStatus103.length > 0 && doneStatus103.toLowerCase().includes('all tasks completed'), 'goalTracker emits summary when all tasks completed');

  // 7. observationEngine null args & read_file false positive + executionTrace circular redaction
  var obsRead103 = obsEng103.generateObservation('read_file', null, { success: true, content: 'Error: simulated text inside file' }, 5, 'sess_obs_103');
  assert.strictEqual(obsRead103.errors.length, 0, 'observationEngine does not flag file contents of successful read_file as errors');
  var circ103 = { token: 'ghp_1234567890123456789012345' };
  circ103.self = circ103;
  execTrace103.startRun('sess_circ_103', 'run_circ_103', 'Prompt', {}, 'm', 'ollama', false);
  execTrace103.recordToolCall('sess_circ_103', 1, { id: 'tc_circ_103', toolName: 'read_file', input: circ103, output: 'ok', success: true, durationMs: 1 });
  var tr103 = execTrace103.getActiveTrace('sess_circ_103');
  assert.ok(tr103 && tr103.steps.length === 1, 'executionTrace handles circular objects without stack overflow');

  console.log('✓ Vector 103 Passed: Batch 4 agents, context, compaction & execution fixes verified.');

  // 112A. Live Browser Refresh Per Iteration, Partitioned Tool Batching & Compact Tool Schemas
  console.log('--- TEST 112A: Live Browser Refresh, Partitioned Batching & Compact Tool Schemas ---');
  var browserState112 = bs112.getBrowserState();
  var prevUrl112 = browserState112.currentUrl;
  var prevTitle112 = browserState112.currentPageTitle;
  var prevPageId112 = browserState112.activePageId;
  try {
    browserState112.currentUrl = 'http://localhost:9100/old.html';
    browserState112.currentPageTitle = 'Old Page';
    browserState112.activePageId = 'page_old_112';
    var sysMsgs112 = [{
      role: 'system',
      content: 'Base Prompt\n\n## ACTIVE BROWSER CONTEXT\n- Current Integrated Browser URL: http://localhost:9100/old.html (Old Page)\n\n## OTHER SECTION\nKeep me\n\n## ACTIVE EXECUTION CONTEXT\nOld block'
    }];

    browserState112.currentUrl = 'http://localhost:9100/updated.html';
    browserState112.currentPageTitle = 'Updated Page';
    browserState112.activePageId = 'page_new_112';
    await ce112.refreshIterationContext(sysMsgs112, 'executing', {}, 'sess_112a', ctx.wsRoot);

    assert.ok(sysMsgs112[0].content.indexOf('http://localhost:9100/updated.html (Updated Page)') !== -1, 'refreshIterationContext injects live updated browser URL and title');
    assert.ok(sysMsgs112[0].content.indexOf('page_new_112') !== -1, 'refreshIterationContext injects updated activePageId');
    assert.strictEqual(sysMsgs112[0].content.indexOf('http://localhost:9100/old.html'), -1, 'refreshIterationContext removes stale startup browser section');
    assert.ok(sysMsgs112[0].content.indexOf('## OTHER SECTION') !== -1, 'refreshIterationContext preserves adjacent prompt sections');
  } finally {
    browserState112.currentUrl = prevUrl112;
    browserState112.currentPageTitle = prevTitle112;
    browserState112.activePageId = prevPageId112;
  }

  var batchCalls112 = [
    { function: { name: 'read_file' } },
    { function: { name: 'list_directory' } },
    { function: { name: 'write_file' } },
    { function: { name: 'find_in_files' } },
    { function: { name: 'readPage' } },
    { function: { name: 'clickElement' } }
  ];
  ensureToolsRegistered();
  var partitions112 = pb112.partitionToolCallBatch(batchCalls112);
  assert.strictEqual(partitions112.length, 4, 'Partitions read-read | write | find-readPage | click cleanly');
  assert.strictEqual(partitions112[0].parallel, true, 'First contiguous read pair runs in parallel');
  assert.deepStrictEqual([partitions112[0].items[0].index, partitions112[0].items[1].index], [0, 1], 'Preserves indices 0,1');
  assert.strictEqual(partitions112[1].parallel, false, 'write_file runs as serialized barrier');
  assert.strictEqual(partitions112[1].items[0].index, 2, 'Preserves index 2');
  assert.strictEqual(partitions112[2].parallel, true, 'Second contiguous read pair runs in parallel');
  assert.deepStrictEqual([partitions112[2].items[0].index, partitions112[2].items[1].index], [3, 4], 'Preserves indices 3,4');
  assert.strictEqual(partitions112[3].parallel, false, 'clickElement runs serialized after readPage');
  assert.strictEqual(partitions112[3].items[0].index, 5, 'Preserves index 5');

  var longMcpDesc = 'Fetch   details   ' + 'x'.repeat(420);
  var compactDef112 = cs112.buildCompactToolDefinition({
    name: 'mcp__srv__sample',
    description: longMcpDesc,
    metadata: { category: 'mcp' },
    parameters: {
      query: { type: 'string', title: 'query', $schema: 'http://json-schema.org/draft-07/schema#', examples: ['a'], description: 'Search   ' + 'y'.repeat(240) }
    },
    required: []
  });
  assert.strictEqual(compactDef112.function.parameters.required, undefined, 'Omits empty required array to save schema tokens');
  assert.strictEqual(compactDef112.function.parameters.properties.query.$schema, undefined, 'Strips $schema metadata noise');
  assert.strictEqual(compactDef112.function.parameters.properties.query.title, undefined, 'Strips redundant title matching property name');
  assert.ok(compactDef112.function.description.length <= 320, 'Clamps verbose MCP tool description');
  assert.ok(compactDef112.function.parameters.properties.query.description.length <= 180, 'Clamps verbose MCP parameter description');

  console.log('✓ Vector 112A Passed: Live browser refresh, partitioned batching & compact schemas verified.');
}
