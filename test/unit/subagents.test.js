// ==========================================
// SUBAGENTS LIFECYCLE AND UI TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as diffManager from '../../src/extension/tools/diffManager.js';
import * as checkpointManager from '../../src/extension/tools/checkpointManager.js';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';
import * as agentState from '../../src/extension/agents/state/agentState.js';
import * as permissions from '../../src/extension/tools/permissions.js';
import * as questionManager from '../../src/extension/tools/questionManager.js';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import * as subagentTypes from '../../src/extension/agents/subagents/subagentTypes.js';
import * as subagentLifecycle from '../../src/extension/agents/subagents/subagentLifecycle.js';
import * as subagentManager from '../../src/extension/agents/subagents/subagentManager.js';
import * as subagentTools from '../../src/extension/tools/subagentTools.js';
import * as subagentStorage from '../../src/UI/manager/subagents/subagentStorage.js';
import * as subagentCards from '../../src/UI/manager/subagents/subagentCards.js';
import * as subagentPanelView from '../../src/UI/manager/subagents/subagentPanelView.js';
var subagentPanel = Object.assign({}, subagentStorage, subagentCards, subagentPanelView);
import { ensureToolsRegistered } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

// Supply the lifecycle fixture explicitly instead of relying on a session name.
async function lifecycleRunner(task, config, options) {
  var signal = options.signal.signal || options.signal;
  function awaitStop(resolve) {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', resolve, { once: true });
  }
  await new Promise(awaitStop);
  return { done: false, stopped: true };
}

export async function runSubagentTests(ctx) {
  subagentManager.setAgentRunner(lifecycleRunner);
  var testDir = ctx.testDir;
  ensureToolsRegistered();
  // --- TEST 51: Subagent Identity & Recursion Blocking ---
  console.log('--- TEST 51: Subagent Identity & Recursion Blocking ---');
  var rootIdent = subagentTypes.createRootIdentity('sess_root_51');
  assert.strictEqual(rootIdent.agentType, 'root');
  assert.strictEqual(rootIdent.depth, 0);

  var subIdent = subagentTypes.createSubagentIdentity({
    parentAgentId: 'root',
    parentSessionId: 'sess_root_51',
    role: 'coder',
    depth: 0
  });
  assert.strictEqual(subIdent.agentType, 'subagent');
  assert.strictEqual(subIdent.depth, 1);
  assert.strictEqual(subIdent.role, 'coder');
  assert.strictEqual(subIdent.parentSessionId, 'sess_root_51');

  // Attempting depth >= MAX_SUBAGENT_DEPTH throws
  var recursionBlocked = false;
  try {
    subagentTypes.createSubagentIdentity({
      parentAgentId: subIdent.agentId,
      parentSessionId: 'sess_root_51',
      role: 'researcher',
      depth: 1
    });
  } catch (recErr) {
    recursionBlocked = true;
    assert.ok(recErr.message.includes('recursion limit'), 'Error states recursion limit reached');
  }
  assert.strictEqual(recursionBlocked, true, 'Subagent cannot spawn child subagents beyond depth 1');

  // Tool filtering: getDefinitions({ agentType: 'subagent' }) excludes rootOnly tools
  var subagentDefs = toolRegistry.getDefinitions({ agentType: 'subagent' });
  for (var dIdx = 0; dIdx < subagentDefs.length; dIdx++) {
    var fnName = subagentDefs[dIdx].function.name;
    assert.notStrictEqual(fnName, 'spawn_subagent', 'spawn_subagent excluded from subagents');
    assert.notStrictEqual(fnName, 'stop_subagent', 'stop_subagent excluded from subagents');
    assert.notStrictEqual(fnName, 'subagents_list', 'subagents_list excluded from subagents');
  }

  // Direct tool execution attempt by a subagent is rejected
  var blockedGen = toolRegistry.execute('spawn_subagent', { role: 'coder', task: 'Nested task' }, {
    agentType: 'subagent',
    sessionId: 'sess_sub_51'
  });
  var blockedRes = await blockedGen.next();
  assert.strictEqual(blockedRes.value.success, false, 'Executing rootOnly tool as subagent is rejected');
  assert.ok(blockedRes.value.message.includes('cannot spawn or control other subagents') || blockedRes.value.message.includes('not available'), 'Error explains rootOnly block');
  console.log('✓ Vector 51 Passed: Subagent identity hierarchy, depth limits, and tool filtering enforced.');


  // --- TEST 52: Subagent Lifecycle & State Machine Transitions ---
  console.log('--- TEST 52: Subagent Lifecycle & State Machine Transitions ---');
  agentState.reset('test_sess_52');
  agentState.transition('thinking', 'test_sess_52');
  agentState.transition('paused', 'test_sess_52');
  assert.strictEqual(agentState.getState('test_sess_52'), 'paused', 'Agent state is paused');
  assert.strictEqual(agentState.LABELS.paused, 'Paused', 'paused has user-friendly label');
  agentState.transition('thinking', 'test_sess_52');
  assert.strictEqual(agentState.getState('test_sess_52'), 'thinking', 'Resumed to thinking');

  assert.strictEqual(subagentLifecycle.canPause('running'), true);
  assert.strictEqual(subagentLifecycle.canPause('thinking'), true);
  assert.strictEqual(subagentLifecycle.canPause('paused'), false);
  assert.strictEqual(subagentLifecycle.canPause('completed'), false);

  assert.strictEqual(subagentLifecycle.canResume('paused'), true);
  assert.strictEqual(subagentLifecycle.canResume('running'), false);
  assert.strictEqual(subagentLifecycle.canResume('completed'), false);

  assert.strictEqual(subagentLifecycle.canStop('running'), true);
  assert.strictEqual(subagentLifecycle.canStop('paused'), true);
  assert.strictEqual(subagentLifecycle.canStop('completed'), false);
  console.log('✓ Vector 52 Passed: Subagent state machine transitions and lifecycle predicates verified.');


  // --- TEST 53: Subagent Manager Lifecycle & Operations ---
  console.log('--- TEST 53: Subagent Manager Lifecycle & Operations ---');
  var spawnedSub = subagentManager.spawnSubagent({
    parentSessionId: 'sess_test_53',
    role: 'architect',
    task: 'Design multi-tenant database schema',
    config: { model: 'llama3:8b', provider: 'ollama' }
  });
  assert.ok(spawnedSub, 'spawnSubagent returns instance');
  assert.ok(spawnedSub.agentId.startsWith('subagent_'), 'agentId has subagent prefix');
  assert.strictEqual(spawnedSub.role, 'architect');
  assert.strictEqual(spawnedSub.status, 'running');

  var subList53 = subagentManager.listSubagents('sess_test_53');
  assert.strictEqual(subList53.length, 1);
  assert.strictEqual(subList53[0].agentId, spawnedSub.agentId);

  // Pause subagent
  var pauseRes = await subagentManager.pauseSubagent(spawnedSub.agentId);
  assert.strictEqual(pauseRes.success, true);
  assert.strictEqual(subagentManager.getSubagent(spawnedSub.agentId).status, 'paused');

  // Resume subagent
  var resumeRes = await subagentManager.resumeSubagent(spawnedSub.agentId);
  assert.strictEqual(resumeRes.success, true);
  assert.strictEqual(subagentManager.getSubagent(spawnedSub.agentId).status, 'running');

  // Stop subagent
  var stopRes = await subagentManager.stopSubagent(spawnedSub.agentId, 'sess_test_53', 'Completed early');
  assert.strictEqual(stopRes.success, true);
  assert.strictEqual(subagentManager.getSubagent(spawnedSub.agentId).status, 'stopped');

  // Cleanup
  subagentManager.disposeSubagents('sess_test_53');
  assert.strictEqual(subagentManager.listSubagents('sess_test_53').length, 0);
  console.log('✓ Vector 53 Passed: Subagent manager spawning, pausing, resuming, stopping, and cleanup verified.');


  // --- TEST 54: Checkpoint & Diff Attribution by Agent ID ---
  console.log('--- TEST 54: Checkpoint & Diff Attribution by Agent ID ---');
  var testWs54 = ctx.testDir;
  var testFile54 = path.join(testWs54, 'agent_file_54.js');
  fs.writeFileSync(testFile54, 'const a = 1;\n', 'utf-8');

  var subagentId54 = 'subagent_tester_54';
  var cp54 = await checkpointManager.createCheckpoint(testWs54, 'agent_file_54.js', 'sess_test_54', subagentId54);
  assert.strictEqual(cp54.agentId, subagentId54);

  var agentCps = await checkpointManager.getCheckpointsByAgent(subagentId54, 'sess_test_54');
  assert.ok(agentCps.length >= 1);
  assert.strictEqual(agentCps[0].agentId, subagentId54);

  // Diff Manager agentId attribution
  var patch54 = diffManager.storePatch({
    id: 'diff_agent_test_54',
    file_path: 'agent_file_54.js',
    original_content: 'const a = 1;\n',
    new_content: 'const a = 2;\n',
    sessionId: 'sess_test_54',
    agentId: subagentId54
  });
  assert.strictEqual(patch54.agentId, subagentId54);

  // Undo agent changes
  fs.writeFileSync(testFile54, 'const a = 999;\n', 'utf-8');
  var undoResult = await checkpointManager.undoAgentChanges(subagentId54, testWs54, 'sess_test_54');
  assert.strictEqual(undoResult.success, true);
  assert.strictEqual(undoResult.restoredCount, 1);
  assert.strictEqual(fs.readFileSync(testFile54, 'utf-8'), 'const a = 1;\n');

  diffManager.rejectPatch('diff_agent_test_54', 'sess_test_54');
  console.log('✓ Vector 54 Passed: Checkpoint and diff attribution per agentId, and targeted rollback verified.');


  // --- TEST 55: Execution Trace Subagent Isolation & Hierarchical Query ---
  console.log('--- TEST 55: Execution Trace Subagent Isolation & Hierarchical Query ---');
  var subagentRun = executionTrace.startRun(
    'sess_sub_55',
    'run_sub_55',
    'Refactor authentication handlers',
    {
      workspaceFolder: testWs54,
      agentId: 'subagent_auth_55',
      parentAgentId: 'root',
      parentSessionId: 'sess_main_55',
      depth: 1,
      role: 'coder',
      agentType: 'subagent'
    },
    'llama3:8b',
    'ollama',
    false
  );

  assert.strictEqual(subagentRun.agentId, 'subagent_auth_55');
  assert.strictEqual(subagentRun.parentSessionId, 'sess_main_55');
  assert.strictEqual(subagentRun.depth, 1);
  assert.strictEqual(subagentRun.role, 'coder');
  assert.strictEqual(subagentRun.agentType, 'subagent');

  executionTrace.recordLLMCall('sess_sub_55', 1, {
    thinking: 'I need to check jwt validation',
    decision: 'call read_file',
    tokens: { input: 150, output: 45, total: 195 },
    durationMs: 400
  });

  executionTrace.finishRun('sess_sub_55', 'completed', {
    totalTokens: { input: 150, output: 45, total: 195 }
  });

  var subTraces55 = executionTrace.getSubagentTraces('sess_main_55');
  assert.ok(subTraces55.length >= 1, 'Found subagent trace for main session');
  var foundTrace = subTraces55[0];
  assert.strictEqual(foundTrace.agentId, 'subagent_auth_55');
  assert.strictEqual(foundTrace.parentSessionId, 'sess_main_55');
  assert.strictEqual(foundTrace.steps.length, 1);
  assert.strictEqual(foundTrace.steps[0].llmCall.thinking, 'I need to check jwt validation');
  console.log('✓ Vector 55 Passed: Execution trace subagent identity isolation and parent-session trace querying verified.');


  // --- TEST 56: Subagent Tools Suite Execution ---
  console.log('--- TEST 56: Subagent Tools Suite Execution ---');
  var subToolCtx = { workspace: testWs54, sessionId: 'sess_suite_56', agentType: 'root' };

  // 1. spawn_subagent tool
  var spawnGen = subagentTools.spawn_subagent({
    role: 'reviewer',
    task: 'Review PR security'
  }, subToolCtx);
  var spEv1 = await spawnGen.next();
  assert.strictEqual(spEv1.value.type, 'action');
  var spEv2 = await spawnGen.next();
  assert.strictEqual(spEv2.value.type, 'tool_result');
  assert.strictEqual(spEv2.value.success, true);
  assert.ok(spEv2.value.agentId);
  assert.strictEqual(spEv2.value.role, 'reviewer');
  var spawnedAgentId56 = spEv2.value.agentId;

  // 2. subagent_status tool
  var statGen = subagentTools.subagent_status({ agentId: spawnedAgentId56 }, subToolCtx);
  await statGen.next();
  var statRes = await statGen.next();
  assert.strictEqual(statRes.value.success, true);
  assert.strictEqual(statRes.value.agentId, spawnedAgentId56);
  assert.strictEqual(statRes.value.role, 'reviewer');

  // 3. subagents_list tool
  var listGen = subagentTools.subagents_list({}, subToolCtx);
  await listGen.next();
  var listRes = await listGen.next();
  assert.strictEqual(listRes.value.success, true);
  assert.ok(listRes.value.count >= 1);

  // 4. pause_subagent tool
  var pauseGen = subagentTools.pause_subagent({ agentId: spawnedAgentId56 }, subToolCtx);
  await pauseGen.next();
  var pauseRes56 = await pauseGen.next();
  assert.strictEqual(pauseRes56.value.success, true);
  assert.strictEqual(pauseRes56.value.status, 'paused');

  // 5. resume_subagent tool
  var resumeGen = subagentTools.resume_subagent({ agentId: spawnedAgentId56 }, subToolCtx);
  await resumeGen.next();
  var resumeRes56 = await resumeGen.next();
  assert.strictEqual(resumeRes56.value.success, true);
  assert.strictEqual(resumeRes56.value.status, 'running');

  // 6. stop_subagent tool
  var stopGen = subagentTools.stop_subagent({ agentId: spawnedAgentId56, reason: 'Test complete' }, subToolCtx);
  await stopGen.next();
  var stopRes56 = await stopGen.next();
  assert.strictEqual(stopRes56.value.success, true);
  assert.strictEqual(stopRes56.value.status, 'stopped');

  subagentManager.disposeSubagents('sess_suite_56');
  console.log('✓ Vector 56 Passed: Complete subagent tools suite execution (spawn, status, list, pause, resume, stop) verified.');


  // --- TEST 57: Subagent UI Panel Rendering & Link Contract ---
  console.log('--- TEST 57: Subagent UI Panel Rendering & Link Contract ---');
  var mockContainer = { innerHTML: '' };
  subagentPanel.renderSubagentsView(mockContainer);
  assert.ok(mockContainer.innerHTML.includes('cr-subagents-panel'), 'Panel renders container');
  assert.ok(mockContainer.innerHTML.includes('cr-bot-avatar-img'), 'Empty state renders bot avatar image');
  assert.ok(mockContainer.innerHTML.includes('No subagents created') || mockContainer.innerHTML.includes('NO SUBAGENTS CREATED'), 'Empty state renders No subagents created text');

  var mockCardSub = {
    agentId: 'sub_test_card',
    role: 'coder',
    task: 'Test dropdown card UI',
    status: 'running',
    trace: {
      steps: [
        {
          llmCall: { thinking: 'Thinking inside dropdown' },
          toolCalls: [{ toolName: 'read_file', input: { path: 'a.js' }, output: 'ok', success: true }]
        }
      ],
      totalTokens: { input: 100, output: 50, total: 150 }
    }
  };
  var cardHtml = subagentPanel.buildSubagentDropdownCardHtml(mockCardSub, true);
  assert.ok(cardHtml.includes('cr-subagent-card'), 'Dropdown card renders details container');
  assert.ok(cardHtml.includes('cr-subagent-head'), 'Dropdown card renders summary head');
  assert.ok(cardHtml.includes('Thought process'), 'Dropdown card renders thought process');
  assert.ok(cardHtml.includes('read_file'), 'Dropdown card renders tool card');
  assert.ok(cardHtml.includes('View Subagent Traces ↗'), 'Dropdown card renders view trace link');

  var mockErrorSub = {
    agentId: 'sub_error_card',
    role: 'debugger',
    task: 'Investigate error',
    status: 'failed',
    error: 'Connection error: Ollama offline'
  };
  var errorCardHtml = subagentPanel.buildSubagentDropdownCardHtml(mockErrorSub, true);
  assert.ok(errorCardHtml.includes('Error Response'), 'Dropdown card renders error banner');
  assert.ok(errorCardHtml.includes('Ollama offline'), 'Dropdown card renders error message');

  console.log('✓ Vector 57 Passed: Subagent UI panel components, dropdown contracts, and link binding verified.');


  // --- TEST 58: Subagent Wait/Async Mode, Lifecycle Status Contract, Startup Reconciliation & Chat Stream UI ---
  console.log('--- TEST 58: Subagent Wait/Async Mode, Lifecycle Status Contract, Startup Reconciliation & Chat Stream UI ---');

  function mockTest58PromiseResolver(resolve) {
    resolve({
      success: true,
      content: 'Mock subagent task executed successfully.'
    });
  }

  function mockTest58Runner(opts) {
    return new Promise(mockTest58PromiseResolver);
  }

  subagentManager.setAgentRunner(mockTest58Runner);

  // 1. spawn_subagent in wait mode
  var waitGen58 = subagentTools.spawn_subagent({
    name: 'auth-reviewer',
    role: 'reviewer',
    task: 'Review auth implementation',
    execution: 'wait'
  }, {
    sessionId: 'sess_suite_58',
    workspaceFolder: testDir,
    agentId: 'root'
  });
  await waitGen58.next();
  var waitRes58 = await waitGen58.next();
  assert.strictEqual(waitRes58.value.success, true);
  assert.strictEqual(waitRes58.value.execution, 'wait');
  assert.strictEqual(waitRes58.value.status, 'completed');
  assert.ok(waitRes58.value.result);
  assert.strictEqual(waitRes58.value.result.summary, 'Mock subagent task executed successfully.');

  // 2. spawn_subagent in async mode
  var asyncGen58 = subagentTools.spawn_subagent({
    name: 'perf-analyzer',
    role: 'debugger',
    task: 'Analyze query bottleneck',
    execution: 'async'
  }, {
    sessionId: 'sess_suite_58',
    workspaceFolder: testDir,
    agentId: 'root'
  });
  await asyncGen58.next();
  var asyncRes58 = await asyncGen58.next();
  assert.strictEqual(asyncRes58.value.success, true);
  assert.strictEqual(asyncRes58.value.execution, 'async');
  assert.ok(asyncRes58.value.agentId);

  // 3. subagent_status comprehensive contract
  var statusGen58 = subagentTools.subagent_status({ agentId: asyncRes58.value.agentId }, { sessionId: 'sess_suite_58' });
  await statusGen58.next();
  var statusRes58 = await statusGen58.next();
  assert.strictEqual(statusRes58.value.success, true);
  assert.strictEqual(typeof statusRes58.value.can_resume, 'boolean');
  assert.strictEqual(typeof statusRes58.value.can_stop, 'boolean');
  assert.ok(Array.isArray(statusRes58.value.tools_used));
  assert.strictEqual(typeof statusRes58.value.elapsed_time_ms, 'number');

  // 4. reconcileOnStartup transitions dead running subagents to interrupted
  var spawnedRec58 = subagentManager.getSubagent(asyncRes58.value.agentId, 'sess_suite_58');
  spawnedRec58.status = 'running';
  subagentManager.reconcileOnStartup('sess_suite_58');
  var recAfter58 = subagentManager.getSubagent(asyncRes58.value.agentId, 'sess_suite_58');
  assert.strictEqual(recAfter58.status, 'interrupted');

  // 5. buildSubagentExecutionChatHtml stream rendering
  var mockSubagentWithTrace58 = {
    agentId: 'subagent_mock_ui',
    role: 'coder',
    task: 'Implement JWT refresh',
    status: 'completed',
    trace: {
      steps: [
        {
          llmCall: {
            thinking: 'Analyzing token expiration logic',
            decision: 'read_file'
          },
          toolCalls: [
            {
              toolName: 'read_file',
              input: { path: 'auth.js' },
              output: 'const token = ...',
              success: true,
              durationMs: 42
            }
          ]
        }
      ],
      totalTokens: { input: 100, output: 50, total: 150 },
      finalResponse: { content: 'Token refresh implemented.' }
    }
  };
  var chatHtml58 = subagentPanel.buildSubagentExecutionChatHtml(mockSubagentWithTrace58);
  assert.ok(chatHtml58.includes('cr-subagent-user-bubble'), 'Chat stream renders user task bubble');
  assert.ok(chatHtml58.includes('Implement JWT refresh'), 'Chat stream renders task text');
  assert.ok(chatHtml58.includes('cr-subagent-think-block'), 'Chat stream renders thinking block');
  assert.ok(chatHtml58.includes('Analyzing token expiration logic'), 'Chat stream renders thinking content');
  assert.ok(chatHtml58.includes('cr-tool-card'), 'Chat stream renders tool cards');
  assert.ok(chatHtml58.includes('read_file'), 'Chat stream renders tool name');
  assert.ok(chatHtml58.includes('Token refresh implemented.'), 'Chat stream renders markdown output');

  subagentManager.disposeSubagents('sess_suite_58');
  subagentManager.setAgentRunner(null);
  console.log('✓ Vector 58 Passed: Subagent wait/async execution, lifecycle status contracts, startup reconciliation, and execution chat HTML rendering verified.');


  // --- TEST 59: Multi-Location Execution Trace Persistence, Subagent Trace Integration & Dropdown Rendering ---
  console.log('--- TEST 59: Multi-Location Execution Trace Persistence, Subagent Trace Integration & Dropdown Rendering ---');
  // Fallback storage deliberately survives restarts. Use a separate identity per test run.
  var session59 = 'sess_suite_59_' + path.basename(path.dirname(testDir));
  var child59 = 'child_' + session59;
  var testStorageDir59 = path.join(testDir, 'global_storage_59');
  if (fs.existsSync(testStorageDir59)) {
    fs.rmSync(testStorageDir59, { recursive: true, force: true });
  }
  executionTrace.setDefaultStoragePath(testStorageDir59);

  // 1. Main agent execution trace lifecycle & multi-location disk save
  var mainTrace59 = executionTrace.startRun(session59, null, 'Build feature architecture', {}, 'qwen2.5-coder', 'ollama', false, { agentId: 'root', role: 'architect', name: 'Root Architect' });
  assert.strictEqual(mainTrace59.status, 'running');
  assert.strictEqual(mainTrace59.sessionId, session59);

  executionTrace.recordLLMCall(session59, 1, {
    thinking: 'Planning module architecture and dependencies',
    decision: 'Call list_directory',
    tokens: { input: 60, output: 30 }
  });

  executionTrace.recordToolCall(session59, 1, {
    toolName: 'list_directory',
    input: { path: 'src/' },
    output: 'agentLoop.js\nsubagentManager.js\nexecutionTrace.js',
    success: true,
    durationMs: 18
  });

  executionTrace.recordFinalResponse(session59, {
    text: 'Architecture plan finalized successfully.'
  });

  var finishedMain59 = executionTrace.finishRun(session59, 'completed');
  assert.strictEqual(finishedMain59.status, 'completed');
  assert.strictEqual(finishedMain59.finalResponse.text, 'Architecture plan finalized successfully.');

  var savedPath59 = await executionTrace.saveTraceToDisk(testStorageDir59, session59);
  assert.ok(savedPath59 && fs.existsSync(savedPath59), 'Trace must be saved to disk');

  var loadedTraces59 = await executionTrace.loadTracesFromDisk(testStorageDir59, session59);
  assert.strictEqual(loadedTraces59.length, 1);
  assert.strictEqual(loadedTraces59[0].steps.length, 1);
  assert.strictEqual(loadedTraces59[0].steps[0].llmCall.thinking, 'Planning module architecture and dependencies');
  assert.strictEqual(loadedTraces59[0].steps[0].toolCalls[0].toolName, 'list_directory');
  assert.strictEqual(loadedTraces59[0].steps[0].toolCalls[0].input.path, 'src/');

  // 2. Subagent execution trace with hierarchical parentSessionId linkage
  var subIdentity59 = {
    agentId: 'subagent_tester_59',
    parentSessionId: session59,
    parentAgentId: 'root',
    agentType: 'subagent',
    role: 'debugger',
    name: 'Security Tester'
  };

  var subRun59 = executionTrace.startRun(child59, null, 'Fuzz test inputs and report vulnerabilities', {}, 'qwen2.5-coder', 'ollama', false, subIdentity59);
  assert.strictEqual(subRun59.parentSessionId, session59);
  assert.strictEqual(subRun59.agentType, 'subagent');

  executionTrace.recordLLMCall(child59, 1, {
    thinking: 'Generating adversarial payloads for boundary inspection',
    decision: 'Call run_command',
    tokens: { input: 120, output: 45 }
  });

  executionTrace.recordToolCall(child59, 1, {
    toolName: 'run_command',
    command: 'npm test -- --grep "security"',
    input: { command: 'npm test -- --grep "security"' },
    output: '0 vulnerabilities found',
    success: true,
    durationMs: 95
  });

  executionTrace.recordFinalResponse(child59, {
    text: 'All boundary assertions passed with zero vulnerabilities.'
  });

  var finishedSub59 = executionTrace.finishRun(child59, 'completed');
  assert.strictEqual(finishedSub59.status, 'completed');

  var savedSubPath59 = await executionTrace.saveTraceToDisk(testStorageDir59, child59);
  assert.ok(savedSubPath59 && fs.existsSync(savedSubPath59), 'Subagent trace must be persisted to disk');

  // 3. Hierarchical subagent trace lookup by parentSessionId
  var inMemSubTraces59 = executionTrace.getSubagentTraces(session59);
  assert.strictEqual(inMemSubTraces59.length, 1);
  assert.strictEqual(inMemSubTraces59[0].agentId, 'subagent_tester_59');

  var diskSubTraces59 = await executionTrace.loadSubagentTracesFromDisk(testStorageDir59, session59);
  assert.strictEqual(diskSubTraces59.length, 1);
  assert.strictEqual(diskSubTraces59[0].agentId, 'subagent_tester_59');
  assert.strictEqual(diskSubTraces59[0].steps[0].llmCall.thinking, 'Generating adversarial payloads for boundary inspection');
  assert.strictEqual(diskSubTraces59[0].steps[0].toolCalls[0].toolName, 'run_command');
  assert.strictEqual(diskSubTraces59[0].steps[0].toolCalls[0].input.command, 'npm test -- --grep "security"');

  // 4. Dropdown HTML rendering with thinking, tool input arguments, and tool outputs
  var subagentRecord59 = {
    agentId: 'subagent_tester_59',
    role: 'debugger',
    task: 'Fuzz test inputs and report vulnerabilities',
    status: 'completed',
    trace: diskSubTraces59[0]
  };

  var dropdownHtml59 = subagentPanel.buildSubagentDropdownCardHtml(subagentRecord59, true);
  assert.ok(dropdownHtml59.includes('cr-subagent-card'), 'Renders dropdown card container');
  assert.ok(dropdownHtml59.includes('subagent_tester_59'), 'Renders subagent ID');
  assert.ok(dropdownHtml59.includes('Generating adversarial payloads for boundary inspection'), 'Renders thinking content');
  assert.ok(dropdownHtml59.includes('npm test -- --grep') && dropdownHtml59.includes('security'), 'Renders tool input arguments');
  assert.ok(dropdownHtml59.includes('0 vulnerabilities found'), 'Renders tool output text');
  assert.ok(dropdownHtml59.includes('Tokens:'), 'Renders token count badge');

  console.log('✓ Vector 59 Passed: Multi-location execution trace persistence, subagent trace integration & dropdown rendering verified.');


  // --- TEST 60: Subagents UI Scrollability, Exact Toolbar Text, Header Constraints & SVG Chevron Movement Contract ---
  console.log('--- TEST 60: Subagents UI Scrollability, Exact Toolbar Text, Header Constraints & SVG Chevron Movement Contract ---');

  var testSub60 = {
    agentId: 'subagent_coder_1789373651958_3g58',
    role: 'coder',
    task: 'Comprehensive UI scroll and chevron rotation verification',
    status: 'completed',
    thinking: 'Evaluating scroll boundaries and chevron animations',
    toolCalls: [
      { toolName: 'run_command', input: { command: 'npm test' }, output: 'All passed', success: true }
    ],
    trace: {
      steps: [
        {
          llmCall: { thinking: 'Evaluating scroll boundaries and chevron animations' },
          toolCalls: [{ toolName: 'run_command', input: { command: 'npm test' }, output: 'All passed', success: true }]
        }
      ],
      metrics: { totalTokens: { input: 200, output: 80, total: 280 } },
      durationMs: 1200
    }
  };

  // 1. Exact toolbar description text
  var mockContainer60 = { innerHTML: '' };
  subagentPanel.saveSubagentsToLocalStorage('sess_suite_60', [testSub60]);
  subagentPanel.renderSubagentsView(mockContainer60, null, 'sess_suite_60');
  assert.ok(
    mockContainer60.innerHTML.includes('Click on any subagent to view complete execution details'),
    'Toolbar contains clean description text: "Click on any subagent to view complete execution details"'
  );

  // 2. SVG right-pointing chevron in dropdown and tool card
  var cardHtml60 = subagentPanel.buildSubagentDropdownCardHtml(testSub60, true);
  assert.ok(
    cardHtml60.includes('cr-subagent-chevron') && cardHtml60.includes('<polyline points="9 18 15 12 9 6"'),
    'Subagent card header renders SVG chevron'
  );
  assert.ok(
    cardHtml60.includes('cr-tool-card-chevron') && cardHtml60.includes('<polyline points="9 18 15 12 9 6"'),
    'Tool card header renders SVG chevron'
  );
  assert.ok(
    !cardHtml60.includes('cr-think-chevron">▼<'),
    'Thinking chevron does not render colliding text glyph'
  );

  // 3. Formatted final response markdown & code block
  var testSub60Markdown = {
    agentId: 'subagent_coder_json_test',
    role: 'coder',
    task: 'List files',
    status: 'completed',
    result: {
      content: '```json [ {"name": "demo", "type": "directory"}, {"name": "demo.txt", "type": "file"} ] ```'
    }
  };
  var markdownCardHtml60 = subagentPanel.buildSubagentDropdownCardHtml(testSub60Markdown, true);
  assert.ok(
    markdownCardHtml60.includes('md-code-block') && markdownCardHtml60.includes('language-json'),
    'Subagent final response renders formatted markdown code block for JSON'
  );

  // 4. CSS scrollability and rotation contract verification
  var subagentPanelCssContent = readContractSource('src/UI/styles/subagents');
  var dashboardCssContent = readContractSource('src/UI/styles');

  assert.ok(
    subagentPanelCssContent.includes('overflow-y: auto !important') && dashboardCssContent.includes('overflow-y: auto !important'),
    'CSS provides overflow-y: auto !important for scrollability'
  );
  assert.ok(
    subagentPanelCssContent.includes('.cr-subagent-card[open] > .cr-subagent-head .cr-subagent-chevron') &&
    subagentPanelCssContent.includes('rotate(90deg)'),
    'Subagent card chevron rotates 90 degrees when opened'
  );
  assert.ok(
    subagentPanelCssContent.includes('.cr-tool-card[open] .cr-tool-card-chevron') &&
    subagentPanelCssContent.includes('rotate(90deg)'),
    'Tool card chevron rotates 90 degrees when opened'
  );
  assert.ok(
    subagentPanelCssContent.includes('max-width: 220px') && subagentPanelCssContent.includes('text-overflow: ellipsis'),
    'Subagent card name truncates with ellipsis to prevent badge overlap'
  );
  assert.ok(
    subagentPanelCssContent.includes('margin-left: auto') && subagentPanelCssContent.includes('flex-shrink: 0'),
    'Subagent header right status area is anchored to the right without collision'
  );

  console.log('✓ Vector 60 Passed: Subagents UI scrollability, exact toolbar text, header constraints & SVG chevron movement contract verified.');

  // ─────────────────────────────────────────────────────────────
  // TEST 61: Subagent Parallel Non-Blocking Execution & Chat Tool Dropdown Live Updates

  // ─────────────────────────────────────────────────────────────
  console.log('\n--- TEST 61: Subagent Parallel Non-Blocking Execution & Chat Tool Dropdown Live Updates ---');

  function mockTestRunner61(task, config, options) {
    return Promise.resolve({
      content: 'All items listed successfully in directory:\n- demo.txt\n- demo_write.txt',
      summary: 'All items listed successfully in directory:\n- demo.txt\n- demo_write.txt',
      done: true
    });
  }

  subagentManager.setAgentRunner(mockTestRunner61);

  var testParentSession61 = 'test_parent_sess_61_' + Date.now();
  function mockSendEvent61() {}
  function mockAllowPermission61() { return Promise.resolve(true); }

  var mockContext61 = {
    workspace: testWs54 || '.',
    sessionId: testParentSession61,
    rootSessionId: testParentSession61,
    config: {},
    sendEvent: mockSendEvent61,
    askPermission: mockAllowPermission61
  };

  // 1. spawn_subagent in parallel mode must return immediately without waiting
  var parallelGen61 = subagentTools.spawn_subagent({
    id: 'test_sub_parallel_61',
    name: 'ParallelLister',
    task: 'list files in parallel',
    role: 'coder',
    execution: 'parallel'
  }, mockContext61);

  var actionEv61 = (await parallelGen61.next()).value;
  assert.strictEqual(actionEv61.type, 'action');
  assert.strictEqual(actionEv61.execution, 'parallel');

  var toolResultEv61 = (await parallelGen61.next()).value;
  assert.strictEqual(toolResultEv61.type, 'tool_result');
  assert.strictEqual(toolResultEv61.success, true);
  assert.ok(toolResultEv61.status === 'completed' || toolResultEv61.status === 'running');
  assert.strictEqual(toolResultEv61.execution, 'parallel');
  assert.ok(toolResultEv61.output.indexOf('running on the assigned task') !== -1, 'Parallel spawn output confirms running status');

  // 2. waitForSubagent returns clean final response
  var waitRes61 = await subagentManager.waitForSubagent('test_sub_parallel_61', testParentSession61);
  assert.strictEqual(waitRes61.status, 'completed');
  assert.ok(waitRes61.output.indexOf('All items listed successfully') !== -1, 'Subagent produced final response output');

  // 3. wait_for_subagent tool
  var waitGen61 = subagentTools.wait_for_subagent({
    agentId: 'test_sub_parallel_61'
  }, mockContext61);

  var waitAction61 = (await waitGen61.next()).value;
  assert.strictEqual(waitAction61.type, 'action');
  assert.strictEqual(waitAction61.action, 'wait_for_subagent');

  var waitToolRes61 = (await waitGen61.next()).value;
  assert.strictEqual(waitToolRes61.type, 'tool_result');
  assert.strictEqual(waitToolRes61.success, true);
  assert.strictEqual(waitToolRes61.status, 'completed');
  assert.ok(waitToolRes61.output.indexOf('All items listed successfully') !== -1, 'wait_for_subagent tool returned final response');

  // 4. spawn_subagent in wait mode blocks until completion
  var waitSpawnGen61 = subagentTools.spawn_subagent({
    id: 'test_sub_wait_61',
    name: 'WaitLister',
    task: 'list files with blocking wait',
    role: 'coder',
    execution: 'wait'
  }, mockContext61);

  var waitSpawnAction61 = (await waitSpawnGen61.next()).value;
  assert.strictEqual(waitSpawnAction61.execution, 'wait');

  var waitSpawnRes61 = (await waitSpawnGen61.next()).value;
  assert.strictEqual(waitSpawnRes61.type, 'tool_result');
  assert.strictEqual(waitSpawnRes61.success, true);
  assert.strictEqual(waitSpawnRes61.status, 'completed');
  assert.ok(waitSpawnRes61.output.indexOf('All items listed successfully') !== -1, 'wait mode returned final output');

  // 5. ChatSpace.js event handling and routing verification
  var chatSpaceSource = readContractSource('src/UI/manager');
  assert.ok(chatSpaceSource.indexOf("case 'subagent_completed':") !== -1, 'ChatSpace handles subagent_completed');
  assert.ok(chatSpaceSource.indexOf("case 'subagent_failed':") !== -1, 'ChatSpace handles subagent_failed');
  assert.ok(chatSpaceSource.indexOf("isSubagentLifecycle") !== -1, 'ChatSpace routes lifecycle events for parent session');

  // 6. tools.js enum verification
  var toolsDef61 = toolRegistry.getDefinition('spawn_subagent');
  var execEnum61 = toolsDef61.function.parameters.properties.execution.enum;
  assert.ok(execEnum61.indexOf('parallel') !== -1, 'tools.js enum includes parallel');
  assert.ok(execEnum61.indexOf('wait') !== -1, 'tools.js enum includes wait');

  console.log('✓ Vector 61 Passed: Subagent parallel non-blocking execution, live completion dropdown updates & execution routing verified.');


  // --- TEST 66: Subagent Interactive Questions & Cross-Session Resolution ---
  console.log('\n--- TEST 66: Subagent Interactive Questions & Cross-Session Resolution ---');

  var subagentSid66 = 'subagent_sess_66';
  var parentSid66 = 'parent_conv_66';
  var rootSid66 = 'parent_conv_66';

  // 1. Create question with subagent context
  var subQ = questionManager.createQuestion(
    'Which database driver should we install?',
    ['pg', 'mysql2', 'sqlite3'],
    subagentSid66,
    300000,
    parentSid66,
    rootSid66,
    'DB Subagent',
    'subagent'
  );

  assert.strictEqual(subQ.sessionId, subagentSid66, 'Question sessionId matches subagent');
  assert.strictEqual(subQ.parentSessionId, parentSid66, 'Question parentSessionId matches parent');
  assert.strictEqual(subQ.rootSessionId, rootSid66, 'Question rootSessionId matches root');
  assert.strictEqual(subQ.agentName, 'DB Subagent', 'Question agentName matches');
  assert.strictEqual(subQ.agentType, 'subagent', 'Question agentType matches');

  // 2. An unrelated intruder session should be rejected
  var intruderRes66 = questionManager.resolveQuestion(subQ.id, 'mysql2', 'intruder_session_66');
  assert.strictEqual(intruderRes66.success, false, 'Intruder session cannot resolve subagent question');

  // 3. Parent session can resolve subagent question
  var parentRes66 = questionManager.resolveQuestion(subQ.id, 'pg', parentSid66);
  assert.strictEqual(parentRes66.success, true, 'Parent conversation session successfully resolves subagent question');

  var subQOutcome = await subQ.promise;
  assert.strictEqual(subQOutcome.answered, true, 'Subagent deferred promise resolves as answered');
  assert.strictEqual(subQOutcome.answer, 'pg', 'Subagent deferred promise receives user answer');

  // 4. End-to-end generator execution with subagent toolContext
  var subGen66 = toolRegistry.execute('ask_question', {
    question: 'Select cloud provider:',
    options: ['GCP', 'AWS', 'Azure']
  }, {
    workspace: '.',
    sessionId: subagentSid66,
    parentSessionId: parentSid66,
    rootSessionId: rootSid66,
    agentName: 'Cloud Architect',
    agentType: 'subagent'
  });

  var actEv66 = await subGen66.next();
  assert.strictEqual(actEv66.value.type, 'action', 'Yields action event');

  var askEv66 = await subGen66.next();
  assert.strictEqual(askEv66.value.type, 'ask_question', 'Yields ask_question event');
  assert.strictEqual(askEv66.value.parentSessionId, parentSid66, 'ask_question event has parentSessionId');
  assert.strictEqual(askEv66.value.subagentName, 'Cloud Architect', 'ask_question event has subagentName');

  // Parent resolves the question
  var parentResolveGen = questionManager.resolveQuestion(askEv66.value.id, 'GCP', parentSid66);
  assert.strictEqual(parentResolveGen.success, true, 'Parent session successfully resolves ask_question event');

  var resultEv66 = await subGen66.next();
  assert.strictEqual(resultEv66.value.type, 'tool_result', 'Subagent yields tool_result');
  assert.strictEqual(resultEv66.value.success, true, 'Tool result is successful');
  assert.strictEqual(resultEv66.value.answer, 'GCP', 'Tool result receives parent answer');

  console.log('✓ Vector 66 Passed: Subagent interactive questions, metadata propagation, and parent resolution verified.');


  // --- TEST 67: Unified Subagent Execution, Permission & Diff Lifecycle ---
  console.log('\n--- TEST 67: Unified Subagent Execution, Permission & Diff Lifecycle ---');

  var parentSid67 = 'sess_parent_67_' + Date.now();
  var forwardedEvents67 = [];

  function mockParentSendEvent67(ev) {
    forwardedEvents67.push(ev);
  }

  function mockParentAskPermission67(toolName, args, tcId, sendEv, sid, parentSid) {
    return permissions.requestPermission(toolName, args, tcId, null, sid, parentSid);
  }

  var mockParentCtx67 = {
    workspace: testDir,
    sessionId: parentSid67,
    rootSessionId: parentSid67,
    sendEvent: mockParentSendEvent67,
    askPermission: mockParentAskPermission67
  };

  // 1. Spawn subagent
  var sub67 = subagentManager.spawnSubagent({
    id: 'subagent_writer_67',
    name: 'SampleFileWriter',
    role: 'coder',
    task: 'Create sample.txt',
    parentSessionId: parentSid67,
    execution: 'async'
  }, mockParentCtx67);

  assert.ok(sub67, 'Subagent created successfully');
  assert.strictEqual(sub67.parentSessionId, parentSid67, 'Subagent parentSessionId matches');

  // 2. Simulate subagent invoking permission-requiring tool (e.g. write_file)
  var permCallId67 = 'perm_call_67_' + Date.now();
  var permPromise67 = permissions.requestPermission('write_file', { file_path: 'sample.txt' }, permCallId67, null, sub67.sessionId, parentSid67);

  // Verify parent session can resolve subagent permission
  var resolvePermRes67 = permissions.resolvePermission(permCallId67, true, {
    tool: 'write_file',
    sessionId: parentSid67,
    parentSessionId: parentSid67
  }, parentSid67);

  assert.strictEqual(resolvePermRes67, true, 'Parent conversation session successfully resolves subagent permission');
  var permApproved67 = await permPromise67;
  assert.strictEqual(permApproved67, true, 'Subagent permission promise unblocks as approved without hanging');

  // 3. Simulate subagent forwarding trace_updated and diff events
  sub67.sendEvent({
    type: 'trace_updated',
    trace: {
      sessionId: sub67.sessionId,
      steps: [{ llmCall: { thinking: 'Writing sample.txt' } }]
    }
  });

  var foundTraceEv67 = false;
  for (var fti = 0; fti < forwardedEvents67.length; fti++) {
    if (forwardedEvents67[fti].type === 'trace_updated' && forwardedEvents67[fti].agentType === 'subagent') {
      foundTraceEv67 = true;
      assert.strictEqual(forwardedEvents67[fti].subagentName, 'SampleFileWriter');
      assert.strictEqual(forwardedEvents67[fti].parentSessionId, parentSid67);
      break;
    }
  }
  assert.strictEqual(foundTraceEv67, true, 'subagentSendEvent forwards trace_updated to parentCtx with subagent metadata');

  // 4. Verify diffManager applies subagent diff when approved by parent session
  var diffId67 = 'diff_sub_67_' + Date.now();
  var patch67 = diffManager.storePatch({
    id: diffId67,
    file_path: 'sample_67.txt',
    original_content: '',
    new_content: 'Hello from subagent',
    is_new_file: true,
    sessionId: sub67.sessionId,
    parentSessionId: parentSid67,
    rootSessionId: parentSid67,
    subagentName: 'SampleFileWriter'
  });

  assert.strictEqual(patch67.status, 'pending', 'Subagent patch is pending');
  var applyDiffRes67 = await diffManager.applyPatch(diffId67, testDir, parentSid67);
  assert.strictEqual(applyDiffRes67.success, true, 'Parent session successfully approves subagent diff without cross-session rejection');

  // Cleanup
  subagentManager.disposeSubagents(parentSid67);
  console.log('✓ Vector 67 Passed: Unified subagent execution, permission & diff lifecycle verified without 5-minute hang.');


  // --- TEST 68: Subagent Tool Dropdown & Diff Isolation to Subagent View ---
  console.log('\n--- TEST 68: Subagent Tool Dropdown & Diff Isolation to Subagent View ---');
  var parentSid68 = 'session_parent_68_' + Date.now();
  var subagentPanelModule = Object.assign(
    {},
    await import('../../src/UI/manager/subagents/subagentStorage.js'),
    await import('../../src/UI/manager/subagents/subagentCards.js'),
    await import('../../src/UI/manager/subagents/subagentPanelView.js')
  );

  // 1. Verify buildSubagentDiffCardHtml renders complete diff with Accept/Reject buttons
  var sampleDiff68 = {
    id: 'diff_sample_68',
    file_path: 'sample.txt',
    is_new_file: true,
    original_content: '',
    new_content: 'This is a sample test file.',
    status: 'pending'
  };
  var diffHtml68 = subagentPanelModule.buildSubagentDiffCardHtml(sampleDiff68);
  assert.ok(diffHtml68.includes('cr-diff-card'), 'Diff card element is rendered');
  assert.ok(diffHtml68.includes('sample.txt'), 'File path is rendered');
  assert.ok(diffHtml68.includes('cr-diff-accept'), 'Accept button is rendered');
  assert.ok(diffHtml68.includes('cr-diff-reject'), 'Reject button is rendered');
  assert.ok(diffHtml68.includes('cr-diff-line-add'), 'Additions diff lines are rendered');

  // 2. Verify buildSubagentDropdownCardHtml includes diffsHtml for subagents with diffs
  var subagentWithDiff68 = {
    agentId: 'sub_diff_68',
    id: 'sub_diff_68',
    name: 'SampleFileWriter',
    role: 'coder',
    status: 'completed',
    diffs: [sampleDiff68]
  };
  var subCardHtml68 = subagentPanelModule.buildSubagentDropdownCardHtml(subagentWithDiff68, true);
  assert.ok(subCardHtml68.includes('cr-subagent-diffs-section'), 'Subagent card houses diffs section');
  assert.ok(subCardHtml68.includes('diff_sample_68'), 'Diff card is rendered inside subagent dropdown card');

  // 3. Verify subagentManager stores and returns diffs in listSubagents
  function dummySendEvent68() {}
  var sub68 = subagentManager.spawnSubagent({
    id: 'sub_test_68',
    name: 'SampleFileWriter',
    role: 'coder',
    task: 'Create sample.txt',
    parentSessionId: parentSid68
  }, {
    sessionId: parentSid68,
    sendEvent: dummySendEvent68
  });

  sub68.sendEvent({
    type: 'request_diff',
    id: 'diff_event_68',
    file_path: 'sample.txt',
    original_content: '',
    new_content: 'content from subagent',
    is_new_file: true,
    subagentId: 'sub_test_68',
    parentSessionId: parentSid68
  });

  var listedSubs68 = subagentManager.listSubagents(parentSid68);
  assert.ok(listedSubs68.length > 0, 'Subagent listed');
  var foundSub68 = null;
  for (var lsi = 0; lsi < listedSubs68.length; lsi++) {
    if (listedSubs68[lsi].id === 'sub_test_68') {
      foundSub68 = listedSubs68[lsi];
      break;
    }
  }
  assert.ok(foundSub68 !== null, 'Subagent found');
  assert.ok(Array.isArray(foundSub68.diffs), 'Subagent has diffs array');
  assert.strictEqual(foundSub68.diffs.length, 1, 'Subagent recorded the diff event');
  assert.strictEqual(foundSub68.diffs[0].id, 'diff_event_68', 'Diff ID is stored on subagent');

  subagentManager.disposeSubagents(parentSid68);
  console.log('✓ Vector 68 Passed: Subagent tool dropdown & diff isolation to subagent view verified.');


  // --- TEST 69: Subagent Diff Permission Prompt in ChatSpace & Bi-Directional Diff Approval Sync ---
  console.log('\n--- TEST 69: Subagent Diff Permission Prompt in ChatSpace & Bi-Directional Diff Approval Sync ---');

  var chatSpaceCode69 = readContractSource('src/UI/manager') + '\n' + readContractSource('src/UI/controller');
  assert.ok(chatSpaceCode69.includes('function appendSubagentDiffPermissionCard'), 'appendSubagentDiffPermissionCard is defined in ChatSpace.js');
  assert.ok(chatSpaceCode69.includes('cr-diff-permission-card'), 'cr-diff-permission-card class is present in ChatSpace.js');
  assert.ok(chatSpaceCode69.includes('window.refreshActiveAgentControls'), 'refreshActiveAgentControls is exposed on window');

  var dashboardCode69 = readContractSource('src/UI/manager/subagents');
  assert.ok(dashboardCode69.includes('window.refreshActiveAgentControls'), 'Dashboard.js syncs diff approval with ChatSpace');

  var subagentPanelCode69 = readContractSource('src/UI/manager/subagents');
  assert.ok(subagentPanelCode69.includes('window.refreshActiveAgentControls'), 'SubagentPanel.js syncs diff approval with ChatSpace');

  console.log('✓ Vector 69 Passed: Subagent diff permission prompt in ChatSpace & bi-directional approval sync verified.');


  // --- TEST 70: Subagent Diff Status Persistence & Multi-View Approval Sync ---
  console.log('\n--- TEST 70: Subagent Diff Status Persistence & Multi-View Approval Sync ---');

  var parentSid70 = 'sess_suite_70_' + Math.random().toString(36).slice(2, 8);
  var spawnedRec70 = subagentManager.spawnSubagent({
    name: 'DiffSyncTester',
    role: 'coder',
    task: 'Test diff status persistence and sync',
    parentSessionId: parentSid70,
    execution: 'wait'
  }, { sessionId: parentSid70 });

  // Send a mock request_diff event to the subagent
  spawnedRec70.sendEvent({
    type: 'request_diff',
    id: 'diff_event_70',
    subagentId: spawnedRec70.agentId,
    agentType: 'subagent',
    file_path: 'sub_test/example.txt',
    original_content: 'old text',
    new_content: 'new text',
    tool: 'write_file',
    status: 'pending',
    sessionId: spawnedRec70.sessionId,
    parentSessionId: parentSid70
  });

  // Update diff status in subagentManager
  subagentManager.updateSubagentDiffStatus('diff_event_70', 'approved');

  var subList70 = subagentManager.listSubagents(parentSid70);
  assert.ok(subList70 && subList70.length > 0, 'Subagents listed for session 70');
  var targetSub70 = subList70[0];
  assert.ok(targetSub70.diffs && targetSub70.diffs.length > 0, 'Subagent diffs retained');
  assert.strictEqual(targetSub70.diffs[0].status, 'approved', 'Diff status in subagentManager updated to approved');

  // Verify SubagentPanel updateSubagentDiffStatus export and buildSubagentDiffCardHtml
  assert.strictEqual(typeof subagentPanel.updateSubagentDiffStatus, 'function', 'SubagentPanel exports updateSubagentDiffStatus');

  var pendingHtml70 = subagentPanel.buildSubagentDiffCardHtml({
    id: 'diff_pending_70',
    file_path: 'sub_test/example.txt',
    original_content: 'old',
    new_content: 'new',
    status: 'pending'
  });
  assert.ok(pendingHtml70.includes('cr-diff-accept'), 'Pending diff card contains Accept button');
  assert.ok(pendingHtml70.includes('cr-diff-reject'), 'Pending diff card contains Reject button');
  assert.ok(pendingHtml70.includes('cr-diff-status" style="display:none"'), 'Pending diff card contains hidden status element for dynamic updates');

  var approvedHtml70 = subagentPanel.buildSubagentDiffCardHtml({
    id: 'diff_approved_70',
    file_path: 'sub_test/example.txt',
    original_content: 'old',
    new_content: 'new',
    status: 'approved'
  });
  assert.ok(!approvedHtml70.includes('cr-diff-accept'), 'Approved diff card does NOT contain Accept button');
  assert.ok(!approvedHtml70.includes('cr-diff-reject'), 'Approved diff card does NOT contain Reject button');
  assert.ok(approvedHtml70.includes('✓ APPROVED'), 'Approved diff card displays APPROVED badge');

  // Verify ChatSpace and Dashboard persistence contract
  var chatSpaceCode70 = readContractSource('src/UI/manager/diffs') + '\n' + readContractSource('src/UI/main.js');
  assert.ok(chatSpaceCode70.includes('function updateSubagentDiffStatus'), 'ChatSpace defines updateSubagentDiffStatus');
  assert.ok(chatSpaceCode70.includes('window.updateSubagentDiffStatus'), 'ChatSpace exposes updateSubagentDiffStatus on window');

  var extensionCode70 = readContractSource('src/extension/manager/diffs');
  assert.ok(extensionCode70.includes("updateSubagentDiffStatus(message.diffId, result && result.success ? 'approved' : 'rejected')") || extensionCode70.includes("updateSubagentDiffStatus(message.diffId, 'approved')"), 'diffDecisionService updates subagent diff status on acceptDiff');
  assert.ok(extensionCode70.includes("updateSubagentDiffStatus(message.diffId, 'rejected')"), 'diffDecisionService updates subagent diff status on rejectDiff');

  subagentManager.disposeSubagents(parentSid70);
  console.log('✓ Vector 70 Passed: Subagent diff status persistence & multi-view approval sync verified.');


  // --- TEST 71: Subagent Checkpointing, Diff Undo Actions & Cross-Session Rollback ---
  console.log('\n--- TEST 71: Subagent Checkpointing, Diff Undo Actions & Cross-Session Rollback ---');

  var testWs71 = path.resolve('scratch/test_ws_71_' + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(testWs71, { recursive: true });
  var subagentDir71 = path.join(testWs71, 'subagent_test');
  fs.mkdirSync(subagentDir71, { recursive: true });
  var sampleFile71 = path.join(subagentDir71, 'sample.txt');
  fs.writeFileSync(sampleFile71, 'Initial Content');

  var parentSid71 = 'sess_suite_71_' + Math.random().toString(36).slice(2, 8);
  var subagentId71 = 'subagent_tester_71';
  var subagentSessionId71 = parentSid71 + '_' + subagentId71;

  // 1. Create a checkpoint from a subagent write_file action
  var cpRecord71 = await checkpointManager.createCheckpoint(
    testWs71,
    'subagent_test/sample.txt',
    subagentSessionId71,
    subagentId71
  );
  fs.writeFileSync(sampleFile71, 'Modified Content by Subagent');

  assert.ok(cpRecord71, 'Checkpoint created for subagent file modification');
  assert.strictEqual(cpRecord71.agentId, subagentId71, 'Checkpoint recorded with subagent agent_id');

  // 2. Undo the subagent checkpoint from the parent session
  var undoRes71 = await checkpointManager.undoCheckpointById(cpRecord71.id, testWs71, parentSid71);
  assert.ok(undoRes71.success, 'Subagent checkpoint undone successfully from parent session: ' + (undoRes71.message || ''));
  var restoredContent71 = fs.readFileSync(sampleFile71, 'utf-8');
  assert.strictEqual(restoredContent71, 'Initial Content', 'File content restored to initial state');

  // 3. Test UI rendering of Undo button on approved subagent diff cards
  var approvedSubagentDiff71 = {
    id: 'diff_sub_71',
    file_path: 'subagent_test/sample.txt',
    original_content: 'Initial Content',
    new_content: 'Modified Content',
    status: 'approved',
    checkpointId: cpRecord71.id
  };
  var diffHtml71 = subagentPanelModule.buildSubagentDiffCardHtml(approvedSubagentDiff71);
  assert.ok(diffHtml71.includes('cr-action-undo'), 'Approved subagent diff card renders Undo button');
  assert.ok(diffHtml71.includes('↩ Undo'), 'Approved subagent diff card displays Undo label');
  assert.ok(diffHtml71.includes(cpRecord71.id), 'Approved subagent diff card contains checkpointId');

  // 4. Test UI rendering of Undo button on subagent tool cards
  var toolCardWithCp71 = {
    toolName: 'write_file',
    filePath: 'subagent_test/sample.txt',
    checkpointId: cpRecord71.id,
    success: true,
    output: 'Successfully wrote file'
  };
  var toolCardHtml71 = subagentPanelModule.buildSubagentToolCardHtml(toolCardWithCp71);
  assert.ok(toolCardHtml71.includes('cr-tool-undo-bar'), 'Subagent tool card renders cr-tool-undo-bar');
  assert.ok(toolCardHtml71.includes('cr-action-undo'), 'Subagent tool card renders Undo button');
  assert.ok(toolCardHtml71.includes(cpRecord71.id), 'Subagent tool card contains checkpointId');

  // 5. Verify ChatSpace wiring for subagent diff cards and checkpoint undo
  var chatSpaceCode71 = readContractSource('src/UI/manager/diffs') + '\n' + readContractSource('src/UI/manager/chats');
  assert.ok(chatSpaceCode71.includes('card.dataset.filePath = filePath;'), 'ChatSpace attaches filePath to diff cards');
  assert.ok(chatSpaceCode71.includes('setSubagentDiffCheckpoint'), 'ChatSpace provides setSubagentDiffCheckpoint helper');
  assert.ok(chatSpaceCode71.includes('domDiffCards2'), 'ChatSpace checkpoints_created matches diff cards for undo attachment');

  // Clean up workspace
  try {
    fs.rmSync(testWs71, { recursive: true, force: true });
  } catch (_) {}

  console.log('✓ Vector 71 Passed: Subagent checkpointing, diff undo actions & cross-session rollback verified.');


  // --- TEST 72: Undone Checkpoint Status Reflection Across Subagent Chat & Views ---
  console.log('\n--- TEST 72: Undone Checkpoint Status Reflection Across Subagent Chat & Views ---');

  // 1. Verify buildSubagentDiffCardHtml renders Restored badge and removes Undo button when diff is undone
  var restoredDiff72 = {
    id: 'diff_sub_72',
    file_path: 'subagent_test/sample.txt',
    original_content: 'Initial Content',
    new_content: 'Modified Content',
    status: 'restored',
    undone: true,
    restored: true,
    checkpointId: 'cp_test_72'
  };
  var restoredDiffHtml72 = subagentPanelModule.buildSubagentDiffCardHtml(restoredDiff72);
  assert.ok(restoredDiffHtml72.includes('✓ RESTORED'), 'Diff card status displays ✓ RESTORED');
  assert.ok(restoredDiffHtml72.includes('✓ Restored'), 'Diff card displays ✓ Restored action done label');
  assert.ok(!restoredDiffHtml72.includes('↩ Undo'), 'Diff card does NOT display ↩ Undo button once restored');

  // 2. Verify buildSubagentToolCardHtml renders Restored label when tool call is undone
  var restoredTool72 = {
    toolName: 'write_file',
    filePath: 'subagent_test/sample.txt',
    checkpointId: 'cp_test_72',
    success: true,
    undone: true,
    restored: true,
    output: 'Successfully wrote file'
  };
  var restoredToolHtml72 = subagentPanelModule.buildSubagentToolCardHtml(restoredTool72);
  assert.ok(restoredToolHtml72.includes('✓ Restored'), 'Tool card displays ✓ Restored label');
  assert.ok(!restoredToolHtml72.includes('↩ Undo'), 'Tool card does NOT display ↩ Undo button once restored');

  // 3. Verify buildSubagentExecutionChatHtml includes diff cards and restored tool cards
  var subagentWithRestoredChat72 = {
    agentId: 'subagent_chat_72',
    role: 'coder',
    task: 'Write sample file',
    status: 'completed',
    diffs: [restoredDiff72],
    trace: {
      steps: [
        {
          toolCalls: [restoredTool72]
        }
      ]
    }
  };
  var subagentChatHtml72 = subagentPanelModule.buildSubagentExecutionChatHtml(subagentWithRestoredChat72);
  assert.ok(subagentChatHtml72.includes('File Changes &amp; Diffs'), 'Subagent chat stream includes File Changes & Diffs section');
  assert.ok(subagentChatHtml72.includes('✓ RESTORED'), 'Subagent chat stream displays ✓ RESTORED on diff card');
  assert.ok(subagentChatHtml72.includes('✓ Restored'), 'Subagent chat stream displays ✓ Restored on tool card');

  // 4. Verify subagentManager.markSubagentDiffUndone export and backend persistence
  assert.strictEqual(typeof subagentManager.markSubagentDiffUndone, 'function', 'subagentManager exports markSubagentDiffUndone');
  var parentSid72 = 'sess_suite_72_' + Math.random().toString(36).slice(2, 8);
  function noopSendEvent72() {}

  var spawnedSub72 = await subagentManager.spawnSubagent({
    name: 'DiffUndoneTester',
    role: 'coder',
    task: 'Test undo reflection',
    parentSessionId: parentSid72,
    execution: 'async'
  }, { sendEvent: noopSendEvent72 });
  assert.ok(spawnedSub72, 'Subagent spawned for vector 72');

  // Attach a diff to the spawned subagent
  var rawSub72 = subagentManager.getSubagent(spawnedSub72.agentId, parentSid72);
  assert.ok(rawSub72, 'Subagent found in subagentManager');
  rawSub72.diffs = [{
    id: 'diff_backend_72',
    file_path: 'subagent_test/sample.txt',
    checkpointId: 'cp_backend_72',
    status: 'approved'
  }];

  // Call markSubagentDiffUndone
  subagentManager.markSubagentDiffUndone('subagent_test/sample.txt', 'cp_backend_72');
  assert.strictEqual(rawSub72.diffs[0].status, 'restored', 'Subagent diff status updated to restored in subagentManager');
  assert.strictEqual(rawSub72.diffs[0].undone, true, 'Subagent diff marked undone: true in subagentManager');
  assert.strictEqual(rawSub72.diffs[0].restored, true, 'Subagent diff marked restored: true in subagentManager');

  // 5. Verify SubagentPanel markSubagentCheckpointUndone export and storage mutation
  assert.strictEqual(typeof subagentPanelModule.markSubagentCheckpointUndone, 'function', 'SubagentPanel exports markSubagentCheckpointUndone');
  var mockSessionId72 = 'sess_subpanel_72_' + Math.random().toString(36).slice(2, 8);
  var mockSubagents72 = [
    {
      agentId: 'sub_sp_72',
      diffs: [
        {
          id: 'diff_sp_72',
          file_path: 'subagent_test/sample.txt',
          checkpointId: 'cp_sp_72',
          status: 'approved'
        }
      ],
      trace: {
        steps: [
          {
            toolCalls: [
              {
                toolName: 'write_file',
                filePath: 'subagent_test/sample.txt',
                checkpointId: 'cp_sp_72'
              }
            ]
          }
        ]
      }
    }
  ];
  subagentPanelModule.saveSubagentsToLocalStorage(mockSessionId72, mockSubagents72);
  subagentPanelModule.markSubagentCheckpointUndone('subagent_test/sample.txt', 'cp_sp_72');
  var updatedSubs72 = subagentPanelModule.getSubagentListForSession(mockSessionId72);
  assert.ok(updatedSubs72 && updatedSubs72.length > 0, 'Updated subagent list retrieved');
  assert.strictEqual(updatedSubs72[0].diffs[0].status, 'restored', 'SubagentPanel updated diff status to restored');
  assert.strictEqual(updatedSubs72[0].diffs[0].undone, true, 'SubagentPanel updated diff undone to true');
  assert.strictEqual(updatedSubs72[0].trace.steps[0].toolCalls[0].undone, true, 'SubagentPanel updated toolCall undone to true');
  assert.strictEqual(updatedSubs72[0].trace.steps[0].toolCalls[0].restored, true, 'SubagentPanel updated toolCall restored to true');

  // 6. Verify Dashboard and ChatSpace code integration
  var dashboardCode72 = readContractSource('src/UI/main.js') + '\n' + readContractSource('src/UI/controller/dashboard');
  assert.ok(dashboardCode72.includes('window.renderSubagentTracesView =') && dashboardCode72.includes('renderSubagentTracesView'), 'Dashboard exposes renderSubagentTracesView');
  assert.ok(dashboardCode72.includes('window.updateActionsBarStatus(message.filePath, message.success ? "Restored" : "Failed", message.checkpointId);'), 'Dashboard passes checkpointId to updateActionsBarStatus');

  var chatSpaceCode72 = readContractSource('src/UI/manager/diffs') + '\n' + readContractSource('src/UI/controller/chats');
  assert.ok(chatSpaceCode72.includes('statusSpan.textContent = \'✓ \' + statusText.toUpperCase();'), 'ChatSpace updates parent diff card status to RESTORED');
  assert.ok(chatSpaceCode72.includes('window.renderSubagentTracesView(subTracesArea);'), 'ChatSpace refreshes subagent traces view on checkpoint restore');

  subagentManager.disposeSubagents(parentSid72);
  console.log('✓ Vector 72 Passed: Undone checkpoint status reflection across subagent chat & views verified.');

}
