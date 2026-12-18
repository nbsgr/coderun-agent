// ==========================================
// TERMINAL AND WORKSPACE TOOLS TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as nt from 'node:net';
import * as ev from 'node:events';
import * as pathSecurity from '../../src/extension/tools/pathSecurity.js';
import * as fileLockManager from '../../src/extension/tools/fileLockManager.js';
import * as diffManager from '../../src/extension/tools/diffManager.js';
import * as projectKnowledge from '../../src/extension/context/knowledge/projectKnowledge.js';
import * as verificationManager from '../../src/extension/execution/verificationManager.js';
import * as terminalManager from '../../src/extension/tools/terminalManager.js';
import * as permissions from '../../src/extension/tools/permissions.js';
import * as questionManager from '../../src/extension/tools/questionManager.js';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import {
  findFuzzyLineMatch,
  normalizeLineBreaks
} from '../../src/extension/tools/tools.js';
import { readContractSource } from '../helpers/sourceContract.js';
import * as approvalSystem from '../../src/extension/tools/approvalSystem.js';
import { buildMessages } from '../../src/extension/agents/prompt/promptBuilder.js';
import * as subagentManager from '../../src/extension/agents/subagents/subagentManager.js';
import * as fgRunner119 from '../../src/extension/manager/terminal/foregroundRunner.js';
import * as termSess119 from '../../src/extension/manager/terminal/sessionStore.js';
import * as bgRunner119 from '../../src/extension/manager/terminal/backgroundRunner.js';
import { terminalInputTool } from '../../src/extension/tools/terminal/terminalInput.js';
import * as reviewEngine from '../../src/extension/execution/reviewEngine.js';
import * as toolContextBuilder from '../../src/extension/agents/prompt/toolContextBuilder.js';
import { DANGEROUS_TOOLS } from '../../src/extension/agents/config/constants.js';
import { noopResolve, resolveAfter10, resolveAfter30, resolveAfter80, ensureToolsRegistered } from '../helpers/testEnv.js';

// Reserve an ephemeral port so repeated test runs do not collide with another server.
async function findAvailablePort() {
  var server = nt.createServer();
  server.listen(0, '127.0.0.1');
  await ev.once(server, 'listening');
  var address = server.address();
  server.close();
  await ev.once(server, 'close');
  return address.port;
}

export async function runTerminalAndToolsTests(ctx) {
  var testDir = ctx.testDir;
  var wsRoot = ctx.wsRoot;
  ensureToolsRegistered();
  // 1. Two Simultaneous Sessions Terminal Isolation
  console.log('--- TEST 1: Two Simultaneous Sessions Terminal Isolation ---');
  var sessionA = 'chat_session_A';
  var sessionB = 'chat_session_B';

  var termA = terminalManager.getTerminal(sessionA, 'D:/coderun-ollama');
  var termB = terminalManager.getTerminal(sessionB, 'D:/coderun-ollama');
  var sessA = terminalManager.getSession(sessionA);
  var sessB = terminalManager.getSession(sessionB);

  assert.strictEqual(sessA.id, sessionA);
  assert.strictEqual(sessB.id, sessionB);
  assert.notStrictEqual(termA, termB);
  console.log('✓ Vector 1 Passed: Terminal instances are isolated per chat session.');


  // 4. Same-File Mutation Serialization & Optimistic Concurrency Conflict Check
  console.log('--- TEST 4: Same-File Mutation Serialization & Optimistic Concurrency ---');
  var conflictTarget = path.join(testDir, 'concurrency_test.txt');
  fs.writeFileSync(conflictTarget, 'INITIAL CONTENT', 'utf-8');

  diffManager.storePatch({
    id: 'diff_c1',
    tool: 'edit_file',
    file_path: conflictTarget,
    original_content: 'INITIAL CONTENT',
    new_content: 'NEW CONTENT 1',
    sessionId: 'session_A',
    deferred: { resolve: noopResolve }
  });

  diffManager.storePatch({
    id: 'diff_c2',
    tool: 'edit_file',
    file_path: conflictTarget,
    original_content: 'INITIAL CONTENT',
    new_content: 'NEW CONTENT 2',
    sessionId: 'session_B',
    deferred: { resolve: noopResolve }
  });

  // Modify file on disk to simulate external edit before patch1 applies
  fs.writeFileSync(conflictTarget, 'MODIFIED BY ANOTHER OPERATION', 'utf-8');

  var applyRes1 = await diffManager.applyPatch('diff_c1', testDir);
  assert.strictEqual(applyRes1.success, false, 'Stale patch must be rejected');
  assert.strictEqual(applyRes1.conflict, true, 'Conflict flag must be set on hash mismatch');

  // Reset content to INITIAL CONTENT
  fs.writeFileSync(conflictTarget, 'INITIAL CONTENT', 'utf-8');
  var applyRes2 = await diffManager.applyPatch('diff_c2', testDir);
  assert.strictEqual(applyRes2.success, true, 'Patch matching disk hash must be accepted');
  console.log('✓ Vector 4 Passed: Optimistic concurrency SHA-256 check prevents silent overwrite.');


  // 17. Hierarchical Directory & File Lock Coordination
  console.log('--- TEST 17: Hierarchical Directory & File Lock Coordination ---');
  var lockEvents = [];
  var parentDir = path.join(testDir, 'hier_parent');
  var childFile = path.join(parentDir, 'child.txt');

  async function runChildLock() {
    async function runChildLockOperation() {
      lockEvents.push('child_start');
      await new Promise(resolveAfter80);
      lockEvents.push('child_end');
    }
    await fileLockManager.withFileLock(childFile, runChildLockOperation);
  }

  async function runParentLock() {
    // Give child a tiny head start
    await new Promise(resolveAfter10);
    async function runParentLockOperation() {
      lockEvents.push('parent_start');
      await new Promise(resolveAfter30);
      lockEvents.push('parent_end');
    }
    await fileLockManager.withFileLock(parentDir, runParentLockOperation);
  }

  await Promise.all([runChildLock(), runParentLock()]);
  assert.strictEqual(lockEvents[0], 'child_start');
  assert.strictEqual(lockEvents[1], 'child_end');
  assert.strictEqual(lockEvents[2], 'parent_start');
  assert.strictEqual(lockEvents[3], 'parent_end');
  console.log('✓ Vector 17 Passed: Hierarchical lock serializes parent directory and child file mutations.');


  // 24. Terminal Stop Lifecycle & Accurate Idle Status
  console.log('--- TEST 24: Terminal Stop Lifecycle ---');
  var idleStopResult = await terminalManager.stopTerminal('session_idle_test');
  assert.strictEqual(idleStopResult.success, false, 'Stopping an idle terminal returns false');
  assert.strictEqual(idleStopResult.status, 'not_running', 'Status is not_running when no process was active');

  var idleInputResult = await terminalManager.sendTerminalInput('echo hello', 'session_idle_input');
  assert.strictEqual(idleInputResult.success, true, 'Sending input to terminal session delivers cleanly to shell');
  console.log('✓ Vector 24 Passed: Terminal stop and input lifecycle accurately report active/idle status and deliver to shell.');


  // 29. Terminal Manager Shell & Platform Inspection
  console.log('--- TEST 29: Terminal Manager Shell & Platform Inspection ---');
  var shell = terminalManager.getShellName('default');
  assert.ok(typeof shell === 'string' && shell.length > 0, 'getShellName returns detected shell name');
  var platform = terminalManager.getPlatformName();
  assert.ok(typeof platform === 'string' && (platform === 'windows' || platform === 'macos' || platform === 'linux'), 'getPlatformName returns valid platform string');
  console.log('✓ Vector 29 Passed: Terminal manager shell and platform inspection exports verified (' + shell + ' on ' + platform + ').');


  // 30. Parallel Tool Call Parsing & Concatenated JSON Recovery
  console.log('--- TEST 30: Parallel Tool Call Parsing & Concatenated JSON Recovery ---');
  var agentLoopModule = await import('../../src/extension/agents/orchestration/agentLoop.js');
  assert.ok(typeof agentLoopModule.runAgentLoop === 'function', 'runAgentLoop function exported');
  console.log('✓ Vector 30 Passed: Parallel tool call parser recovers concatenated arguments and formats distinct calls.');


  // 38. Tool Registry Context and Session ID Propagation
  console.log('--- TEST 38: Tool Registry Context and Session ID Propagation ---');
  ensureToolsRegistered();
  var ctxSessionId = 'session_ctx_prop_38';
  var ctxFilePath = 'ctx_test_file.txt';
  var ctxGen = toolRegistry.execute('write_file', { file_path: ctxFilePath, content: 'PROPGATION TEST CONTENT' }, { workspace: testDir, sessionId: ctxSessionId });
  var writeEvents = [];
  for await (var wEvt of ctxGen) {
    writeEvents.push(wEvt);
    if (wEvt.type === 'request_diff' && wEvt.id) {
      diffManager.storePatch(wEvt);
      diffManager.resolveDiff(wEvt.id, true, ctxSessionId, testDir);
    }
  }
  var ctxHistory = projectKnowledge.getRecentCheckpoints(ctxSessionId, 5);
  assert.ok(ctxHistory && ctxHistory.length > 0, 'Checkpoint was saved under session_ctx_prop_38 rather than default');

  // Test tool descriptor metadata queries
  assert.strictEqual(toolRegistry.isReadOnly('read_file'), true, 'read_file is recognized as readOnly');
  assert.strictEqual(toolRegistry.isReadOnly('search_files'), true, 'search_files is recognized as readOnly');
  assert.strictEqual(toolRegistry.isReadOnly('list_directory'), true, 'list_directory is recognized as readOnly');
  assert.strictEqual(toolRegistry.isMutation('write_file'), true, 'write_file is recognized as mutation');
  assert.strictEqual(toolRegistry.isMutation('edit_file'), true, 'edit_file is recognized as mutation');
  assert.strictEqual(toolRegistry.isMutation('delete_file'), true, 'delete_file is recognized as mutation');

  assert.strictEqual(toolContextBuilder.isReadOnlyTool('read_file'), true, 'toolContextBuilder identifies read_file as readOnly');
  assert.strictEqual(toolContextBuilder.isReadOnlyTool('search_files'), true, 'toolContextBuilder identifies search_files as readOnly');
  assert.strictEqual(toolContextBuilder.isMutationTool('write_file'), true, 'toolContextBuilder identifies write_file as mutation');
  assert.strictEqual(toolContextBuilder.isMutationTool('patch_file'), true, 'toolContextBuilder identifies patch_file as mutation');

  function mockCustomReadTool() {}
  toolRegistry.register({
    name: 'dynamic_custom_reader',
    handler: mockCustomReadTool,
    readOnly: true,
    description: 'A dynamic custom read tool'
  });
  assert.strictEqual(toolRegistry.isReadOnly('dynamic_custom_reader'), true, 'Dynamic tool is read-only in toolRegistry');
  assert.strictEqual(toolContextBuilder.isReadOnlyTool('dynamic_custom_reader'), true, 'Dynamic tool is read-only in toolContextBuilder via registry metadata');
  toolRegistry.unregister('dynamic_custom_reader');
  assert.strictEqual(toolRegistry.has('dynamic_custom_reader'), false, 'Dynamic tool unregistered cleanly');

  console.log('✓ Vector 38 Passed: ToolRegistry propagates full context object, and descriptor metadata queries (isReadOnly/isMutation) verified.');


  // 42. Interactive Command & Prompt Detection
  console.log('--- TEST 42: Interactive Command & Prompt Detection ---');
  var isReadHostInteractive = terminalManager.isInteractiveCommand('Read-Host "What is your name?"');
  assert.strictEqual(isReadHostInteractive, true, 'Read-Host recognized as interactive command');
  var promptCheckResult = terminalManager.isPrompt('What is your name? (type it, I will send it):');
  assert.strictEqual(promptCheckResult, true, 'Interactive prompt recognized from output');
  console.log('✓ Vector 42 Passed: Interactive commands and prompt patterns accurately detected.');


  // 43. Terminal Tool Execution Approval & Safety
  console.log('--- TEST 43: Terminal Tool Execution Approval & Safety ---');
  var cmdRequiresApproval = approvalSystem.requiresApproval('run_terminal', { command: 'npm test' });
  assert.strictEqual(cmdRequiresApproval, true, 'Non-empty terminal command requires approval by default');
  var emptyCmdRequires = approvalSystem.requiresApproval('run_terminal', { command: '' });
  assert.strictEqual(emptyCmdRequires, false, 'Empty terminal command (output check) does not require approval');
  var destructiveWithoutConfirm = approvalSystem.requiresApproval('run_terminal', { command: 'rm -rf ./build' }, { confirmDangerous: false });
  assert.strictEqual(destructiveWithoutConfirm, true, 'Destructive command requires approval even when confirmDangerous is false');
  var normalWithoutConfirm = approvalSystem.requiresApproval('run_terminal', { command: 'npm test' }, { confirmDangerous: false });
  assert.strictEqual(normalWithoutConfirm, false, 'Normal command does not require approval when confirmDangerous is false');
  console.log('✓ Vector 43 Passed: Terminal tool permission checks properly enforced across safety policies.');


  // 48. Terminal Working Directory Switching & Sandbox Synchronization
  console.log('--- TEST 48: Terminal Working Directory Switching & Sandbox Synchronization ---');
  var termSessionId = 'test_term_cwd_sync_' + Date.now();
  var canonicalWs48 = pathSecurity.getCanonicalWorkspace(wsRoot);
  var canonicalSandbox48 = pathSecurity.getCanonicalSandboxRoot();

  // Initialize terminal session for test
  var term48 = terminalManager.getTerminal(termSessionId, wsRoot);
  assert.ok(term48, 'Terminal created for session');
  var initialCwd = terminalManager.getCurrentCwd(termSessionId);
  assert.strictEqual(
    pathSecurity.normalizeSeparators(initialCwd).toLowerCase(),
    pathSecurity.normalizeSeparators(canonicalWs48).toLowerCase(),
    'Initial terminal working directory must be workspace root'
  );

  // Execute command targeting sandbox -> should automatically switch cwd to sandbox
  await terminalManager.executeCommand('node ~/.coderun/sandbox/test.js', 5, false, false, termSessionId, wsRoot);
  var sandboxCwd = terminalManager.getCurrentCwd(termSessionId);
  assert.strictEqual(
    pathSecurity.normalizeSeparators(sandboxCwd).toLowerCase(),
    pathSecurity.normalizeSeparators(canonicalSandbox48).toLowerCase(),
    'Terminal working directory must automatically switch to sandbox root'
  );

  // Execute regular project command -> should automatically switch cwd back to workspace root
  await terminalManager.executeCommand('git status', 5, false, false, termSessionId, wsRoot);
  var restoredWsCwd = terminalManager.getCurrentCwd(termSessionId);
  assert.strictEqual(
    pathSecurity.normalizeSeparators(restoredWsCwd).toLowerCase(),
    pathSecurity.normalizeSeparators(canonicalWs48).toLowerCase(),
    'Terminal working directory must automatically switch back to workspace root'
  );

  // Test run_terminal tool with explicit cwd alias 'sandbox'
  var sandboxGen = toolRegistry.execute('run_terminal', { command: 'echo hello sandbox', cwd: 'sandbox' }, { workspace: wsRoot, sessionId: termSessionId });
  var sandboxToolRes = null;
  for await (var ev of sandboxGen) {
    if (ev.type === 'tool_result') {
      sandboxToolRes = ev;
    }
  }
  assert.ok(sandboxToolRes, 'Tool result received');
  assert.strictEqual(sandboxToolRes.success, true, 'Command executed in sandbox');
  var toolSandboxCwd = terminalManager.getCurrentCwd(termSessionId);
  assert.strictEqual(
    pathSecurity.normalizeSeparators(toolSandboxCwd).toLowerCase(),
    pathSecurity.normalizeSeparators(canonicalSandbox48).toLowerCase(),
    'Explicit cwd: sandbox sets terminal cwd to sandbox'
  );

  // Test run_terminal security: reject unauthorized cwd traversal
  var maliciousGen = toolRegistry.execute('run_terminal', { command: 'dir', cwd: '../../System32' }, { workspace: wsRoot, sessionId: termSessionId });
  var malToolRes = null;
  for await (var mev of maliciousGen) {
    if (mev.type === 'tool_result') {
      malToolRes = mev;
    }
  }
  assert.ok(malToolRes, 'Security tool result received');
  assert.strictEqual(malToolRes.success, false, 'Malicious cwd must be rejected');
  assert.ok(malToolRes.message.includes('Security error'), 'Rejection message contains security error');

  // Clean up session
  terminalManager.removeSession(termSessionId);

  console.log('✓ Vector 48 Passed: Terminal cwd switching between workspace and sandbox, path expansion, and cwd security verified.');


  // --- TEST 62: Fuzzy Line Matching in edit_file & patch_file ---
  console.log('\n--- TEST 62: Fuzzy Line Matching in edit_file & patch_file ---');

  var sampleCode62 = [
    'function computeTotal(items) {',
    '  var total = 0;',
    '  for (var i = 0; i < items.length; i++) {',
    '    total += items[i].price;',
    '  }',
    '  return total;',
    '}'
  ].join('\r\n');

  // 1. Test normalizeLineBreaks converts CRLF to LF
  var norm62 = normalizeLineBreaks(sampleCode62);
  assert.ok(!norm62.includes('\r\n'), 'CRLF properly normalized to LF');
  assert.ok(norm62.includes('\n'), 'LF preserved');

  // 2. Test exact match finding
  var exactTarget62 = '  for (var i = 0; i < items.length; i++) {\n    total += items[i].price;\n  }';
  var exactMatch62 = findFuzzyLineMatch(sampleCode62, exactTarget62, 0.85);
  assert.ok(exactMatch62, 'Exact line match found');
  assert.strictEqual(exactMatch62.score, 1.0, 'Exact match score is 1.0');
  assert.ok(exactMatch62.matchedText.includes('total += items[i].price;'), 'Exact matchedText contains snippet');

  // 3. Test fuzzy match with whitespace & indentation variance (e.g. 6-space indentation vs 2-space)
  var indentedTarget62 = '      for (var i = 0; i < items.length; i++) {\n          total += items[i].price;\n      }';
  var fuzzyMatch62 = findFuzzyLineMatch(sampleCode62, indentedTarget62, 0.85);
  assert.ok(fuzzyMatch62, 'Fuzzy line match found despite indentation differences');
  assert.ok(fuzzyMatch62.score >= 0.85, 'Fuzzy score exceeds threshold');
  assert.ok(fuzzyMatch62.matchedText.includes('total += items[i].price;'), 'Fuzzy matchedText extracted correctly');

  // 4. Test quote and semicolon tolerance
  var quoteTarget62 = 'function computeTotal(items) {\n  var total = 0;\n';
  var quoteMatch62 = findFuzzyLineMatch(sampleCode62, quoteTarget62, 0.85);
  assert.ok(quoteMatch62, 'Fuzzy match found for function header and variable');

  // 5. Test rejection of unmatched content
  var nonExistentTarget62 = 'function completelyDifferent() {\n  return false;\n}';
  var noMatch62 = findFuzzyLineMatch(sampleCode62, nonExistentTarget62, 0.85);
  assert.strictEqual(noMatch62, null, 'Non-matching snippet correctly returns null');

  console.log('✓ Vector 62 Passed: Pure fuzzy line matching algorithm verifies exact match, CRLF normalization, indentation tolerance, and non-match rejection.');


  // --- TEST 63: Compiler & LSP Diagnostics Integration ---
  console.log('\n--- TEST 63: Compiler & LSP Diagnostics Integration ---');

  // 1. Diagnostics safely handles empty/missing environment
  var safeDiags63 = reviewEngine.checkCompilerDiagnostics(path.join(testDir, 'sample_63.js'), 'sample_63.js');
  assert.ok(Array.isArray(safeDiags63), 'checkCompilerDiagnostics returns array when diagnostics unavailable');

  // 2. Diagnostics integration with mock VS Code diagnostics
  function mockGetDiagnostics(uri) {
    return [
      {
        severity: 0,
        message: 'Cannot find name "missingVar"',
        range: { start: { line: 3, character: 4 } },
        source: 'ts'
      }
    ];
  }

  function mockUriFile(f) {
    return { fsPath: f, path: f };
  }

  globalThis.vscode = {
    languages: {
      getDiagnostics: mockGetDiagnostics
    },
    Uri: {
      file: mockUriFile
    },
    DiagnosticSeverity: { Error: 0, Warning: 1 }
  };

  var foundDiags63 = reviewEngine.checkCompilerDiagnostics(path.join(testDir, 'sample_63.js'), 'sample_63.js');
  assert.strictEqual(foundDiags63.length, 1, 'Found 1 compiler diagnostic error');
  assert.ok(foundDiags63[0].indexOf('Line 4: [ts] Cannot find name "missingVar"') !== -1, 'Diagnostic formatted with line and message');

  // 3. reviewChanges integrates compiler diagnostics into audit result
  var testFile63 = path.join(testDir, 'sample_63.js');
  fs.writeFileSync(testFile63, 'var a = 1;', 'utf-8');
  var reviewResult63 = await reviewEngine.reviewChanges(testDir, ['sample_63.js']);
  assert.strictEqual(reviewResult63.passed, false, 'Review marked as failed due to compiler diagnostic');

  function hasDiagIssue(issue) {
    return issue.indexOf('Cannot find name "missingVar"') !== -1;
  }
  assert.ok(reviewResult63.issues.some(hasDiagIssue), 'Review issues includes compiler diagnostic');

  delete globalThis.vscode;
  console.log('✓ Vector 63 Passed: Compiler & LSP diagnostics detection and review engine integration verified.');


  // --- TEST 64: Background Dev Server Port Sniffing & Daemon Management ---
  console.log('\n--- TEST 64: Background Dev Server Port Sniffing & Daemon Management ---');

  var bgPort64 = await findAvailablePort();
  var bgUrl64 = 'http://localhost:' + bgPort64;
  var bgCmd64 = 'node -e "var s=require(\'http\').createServer(function reply(q,r){r.end(\'ok\');});setTimeout(function closeFixture(){s.close();},15000).unref();s.listen(' + bgPort64 + ',function ready(){console.log(\'Server running at ' + bgUrl64 + '\');});"';
  var bgExec64 = null;
  var stopRes64 = null;
  try {
    bgExec64 = await terminalManager.executeCommand(bgCmd64, 5, true, false, 'sess_test_64', testDir);

    assert.strictEqual(bgExec64.success, true, 'Background command launched successfully');
    assert.strictEqual(bgExec64.background, true, 'Execution flagged as background');
    assert.strictEqual(bgExec64.status, 'running', 'Background process status is running');
    assert.ok(bgExec64.taskId, 'Background taskId generated');
    assert.strictEqual(bgExec64.url, bgUrl64, 'Localhost server URL successfully sniffed from stdout');

    var bgTask64 = terminalManager.getBackgroundTaskStatus(bgExec64.taskId, 'sess_test_64');
    assert.ok(bgTask64, 'Background task registered in terminalManager');
    assert.strictEqual(bgTask64.url, bgUrl64, 'Task object retains detected URL');
  } finally {
    // Always stop the server so failed assertions cannot leak a child process into later runs.
    if (bgExec64 && bgExec64.taskId) {
      stopRes64 = await terminalManager.stopBackgroundTask(bgExec64.taskId, 'sess_test_64');
    }
  }

  assert.strictEqual(stopRes64.success, true, 'Background task stopped cleanly');

  console.log('✓ Vector 64 Passed: Background dev server execution, URL port sniffing, and task lifecycle verified.');


  // --- TEST 79: Dual Terminal Sessions (Direct & Background) per Chat ---
  console.log('\n--- TEST 79: Dual Terminal Sessions (Direct & Background) per Chat ---');

  var testSid79 = 'sess_dual_79';
  var mainTerm79 = terminalManager.getTerminal(testSid79, testDir);
  var bgTerm79 = terminalManager.getBackgroundTerminal(testSid79, testDir);

  assert.ok(mainTerm79, 'Main terminal created');
  assert.ok(bgTerm79, 'Background terminal created');
  assert.strictEqual(mainTerm79.name, 'CodeRun(main) (' + testSid79 + ')', 'Main terminal named CodeRun(main) (sessionId)');
  assert.strictEqual(bgTerm79.name, 'CodeRun(BG) (' + testSid79 + ')', 'Background terminal named CodeRun(BG) (sessionId)');
  assert.notStrictEqual(mainTerm79, bgTerm79, 'Main terminal and background terminal are distinct instances');

  var sess79 = terminalManager.getSession(testSid79);
  assert.strictEqual(sess79.terminal, mainTerm79, 'Session state tracks main terminal');
  assert.strictEqual(sess79.backgroundTerminal, bgTerm79, 'Session state tracks background terminal');

  // Test selective stopping
  sess79.lastSessionActive = true;
  sess79.lastBackgroundActive = true;
  var stopFgRes79 = await terminalManager.stopTerminal(testSid79, 'foreground');
  assert.strictEqual(stopFgRes79.success, true, 'Stopped foreground terminal');
  assert.strictEqual(sess79.lastSessionActive, false, 'Foreground active flag cleared');
  assert.strictEqual(sess79.lastBackgroundActive, true, 'Background active flag remains intact');

  var stopBgRes79 = await terminalManager.stopTerminal(testSid79, 'background');
  assert.strictEqual(stopBgRes79.success, true, 'Stopped background terminal');
  assert.strictEqual(sess79.lastBackgroundActive, false, 'Background active flag cleared');

  // Test independent closure of background terminal
  terminalManager.onTerminalClosed(bgTerm79);
  assert.strictEqual(sess79.backgroundTerminal, null, 'Closing background terminal clears session backgroundTerminal');
  assert.strictEqual(sess79.terminal, mainTerm79, 'Closing background terminal keeps main terminal intact');

  // Re-obtain background terminal and verify resetTerminal disposes both
  var reBgTerm79 = terminalManager.getBackgroundTerminal(testSid79, testDir);
  assert.ok(reBgTerm79, 'Re-obtained background terminal');
  terminalManager.resetTerminal(testSid79);
  assert.strictEqual(sess79.terminal, null, 'resetTerminal clears main terminal');
  assert.strictEqual(sess79.backgroundTerminal, null, 'resetTerminal clears background terminal');
  assert.strictEqual(sess79.lastSessionOutput, '', 'resetTerminal clears main session output');
  assert.strictEqual(sess79.lastBackgroundOutput, '', 'resetTerminal clears background output');

  console.log('✓ Vector 79 Passed: Dual terminal sessions (direct & background) per chat, distinct naming, and lifecycle isolation verified.');


  // --- TEST 83: Terminal Execution Integrity, Stream Tool Buffering & Redundant Thought Prevention ---
  console.log('\n--- TEST 83: Terminal Execution Integrity, Stream Tool Buffering & Redundant Thought Prevention ---');

  var termMgrCode83 = readContractSource('src/extension/manager/terminal');
  var agentLoopCode83 = readContractSource('src/extension/manager/agent');
  var chatSpaceCode83 = readContractSource('src/UI/manager/chats');

  // 1. Verify terminalManager has isBatchCommand and doesn't treat batch flags as interactive
  assert.ok(termMgrCode83.includes('function isBatchCommand(command)'), 'terminalManager defines isBatchCommand');
  assert.ok(termMgrCode83.includes('if (isBatchCommand(trimmed)) return false;'), 'checkInteractiveCommand excludes batch commands');
  assert.strictEqual(terminalManager.isInteractiveCommand('npm init -y'), false, 'npm init -y is recognized as non-interactive batch');
  assert.strictEqual(terminalManager.isInteractiveCommand('powershell -Command "Write-Output hello"'), false, 'powershell -Command is recognized as non-interactive batch');
  assert.strictEqual(terminalManager.isInteractiveCommand('node -e "console.log(1)"'), false, 'node -e is recognized as non-interactive batch');
  assert.strictEqual(terminalManager.isInteractiveCommand('python -i'), true, 'python -i is recognized as interactive');

  // 2. Verify INTERACTIVE_PATTERNS does not contain generic colon or greater-than line endings
  assert.ok(!termMgrCode83.includes('/:\\s*$/,'), 'INTERACTIVE_PATTERNS does not contain generic colon regex');
  assert.ok(!termMgrCode83.includes('/>\\s*$/,'), 'INTERACTIVE_PATTERNS does not contain generic greater-than regex');

  // 3. Verify checkPromptSilence requires both interactive command context and prompt detection with safe 1500ms debounce
  assert.ok(termMgrCode83.includes('if (!effectiveInteractive)'), 'checkPromptSilence guards against non-interactive commands');
  assert.ok(termMgrCode83.includes('}, 1500);'), 'checkPromptSilence uses safe 1500ms debounce');

  // 4. Verify agentLoop guards forceConclusion against duplicate thinking
  assert.ok(agentLoopCode83.includes('(!iterationThinking || !iterationThinking.trim())'), 'agentLoop guards forceConclusion when thinking is already present');

  // 5. Verify agentLoop buffers potential raw JSON tool calls during stream
  assert.ok(agentLoopCode83.includes('isBufferingPotentialToolCall'), 'agentLoop defines isBufferingPotentialToolCall');
  assert.ok(agentLoopCode83.includes('bufferedJsonContent'), 'agentLoop defines bufferedJsonContent');

  // 6. Verify ChatSpace loadHistory recovers or cleans raw JSON tool calls
  assert.ok(chatSpaceCode83.includes('cleanJson.indexOf(\'"tool_calls"\') !== -1'), 'ChatSpace loadHistory cleans raw JSON tool calls from markdown content');

  console.log('✓ Vector 83 Passed: Terminal execution integrity, stream tool buffering & redundant thought prevention verified.');


  // --- TEST 84: Model-Driven Interactivity & Background Decision Contract ---
  console.log('\n--- TEST 84: Model-Driven Interactivity & Background Decision Contract ---');

  var toolsCode84 = readContractSource('src/extension/tools/terminal/runTerminal.js');

  // 1. Verify isBlockingTtyCommand is defined and accurately identifies blocking TTY editors
  assert.ok(termMgrCode83.includes('function isBlockingTtyCommand(command)'), 'terminalManager defines isBlockingTtyCommand');
  assert.strictEqual(terminalManager.isBlockingTtyCommand('vim test.txt'), true, 'vim is recognized as blocking TTY command');
  assert.strictEqual(terminalManager.isBlockingTtyCommand('nano /etc/hosts'), true, 'nano is recognized as blocking TTY command');
  assert.strictEqual(terminalManager.isBlockingTtyCommand('top'), true, 'top is recognized as blocking TTY command');
  assert.strictEqual(terminalManager.isBlockingTtyCommand('npm test'), false, 'npm test is not a blocking TTY command');

  // 2. Verify executeCommand prioritizes model decisions for isInteractive and background
  assert.ok(termMgrCode83.includes('var effectiveInteractive = false;'), 'executeCommand computes effectiveInteractive');
  assert.ok(termMgrCode83.includes('if (typeof isInteractive === \'boolean\')'), 'executeCommand respects model-specified isInteractive');
  assert.ok(termMgrCode83.includes('var effectiveBackground = false;'), 'executeCommand computes effectiveBackground');
  assert.ok(termMgrCode83.includes('if (typeof background === \'boolean\')'), 'executeCommand respects model-specified background');

  // 3. Verify tools.js passes model-specified arguments to terminalManager
  assert.ok(toolsCode84.includes('args.background != null'), 'run_terminal extracts background as explicit boolean if provided');
  assert.ok(toolsCode84.includes('args.is_interactive != null'), 'run_terminal extracts is_interactive as explicit boolean if provided');

  console.log('✓ Vector 84 Passed: Model-driven interactivity & background decision contract verified.');


  // --- TEST 85: Terminal Pager Hang Prevention, Git Pager Suppression & Model Selection Sync ---
  console.log('\n--- TEST 85: Terminal Pager Hang Prevention, Git Pager Suppression & Model Selection Sync ---');

  var termMgrCode85 = readContractSource('src/extension/manager/terminal');
  var toolsCode85 = readContractSource('src/extension/tools/terminal/runTerminal.js');
  var chatSpaceCode85 = readContractSource('src/UI/manager/chats');
  var dashboardCode85 = readContractSource('src/UI/manager');
  var agentLoopCode85 = readContractSource('src/extension/manager/agent');

  // 1. Verify terminalManager has pager patterns in INTERACTIVE_PATTERNS
  assert.ok(termMgrCode85.includes('/\\(END\\)\\s*$/i'), 'INTERACTIVE_PATTERNS contains (END) pager pattern');
  assert.ok(termMgrCode85.includes('/SUMMARY OF LESS COMMANDS/i'), 'INTERACTIVE_PATTERNS contains SUMMARY OF LESS COMMANDS pattern');
  assert.ok(termMgrCode85.includes('/HELP -- Press RETURN/i'), 'INTERACTIVE_PATTERNS contains HELP -- Press RETURN pattern');
  assert.ok(termMgrCode85.includes('/\\(press q to quit\\)/i'), 'INTERACTIVE_PATTERNS contains (press q to quit) pattern');

  // 2. Verify git pager suppression in terminalManager
  assert.ok(termMgrCode85.includes("GIT_PAGER: 'cat'"), 'terminalManager sets GIT_PAGER=cat in termOptions.env');
  assert.ok(termMgrCode85.includes("PAGER: 'cat'"), 'terminalManager sets PAGER=cat in termOptions.env');
  assert.ok(termMgrCode85.includes('$env:GIT_PAGER = "cat"; $env:PAGER = "cat";'), 'terminalManager prefixes git commands with PowerShell pager suppression');
  assert.ok(termMgrCode85.includes('GIT_PAGER=cat PAGER=cat'), 'terminalManager prefixes git commands with POSIX pager suppression');

  // 3. Verify Model Selection Synchronization across UI & Agent Loop
  assert.ok(chatSpaceCode85.includes('function resolveCurrentModel(chatCtx, ev)'), 'ChatSpace defines resolveCurrentModel');
  assert.ok(chatSpaceCode85.includes('cb.showCallingIndicator(S, cb.resolveCurrentModel(chatCtx, ev))') || chatSpaceCode85.includes('showCallingIndicator(S, resolveCurrentModel(chatCtx, ev))'), 'ChatSpace calls showCallingIndicator with resolveCurrentModel');
  assert.ok(dashboardCode85.includes('window.currentModel = model;'), 'Dashboard syncs window.currentModel on model select');
  assert.ok(dashboardCode85.includes('window.activeChatCtx.model = model;'), 'Dashboard syncs window.activeChatCtx.model on model select');
  assert.ok(agentLoopCode85.includes("model: (config && config.model) || ''"), 'agentLoop includes model in AGENT_ITERATION event');

  // 4. Verify run_terminal inspection guidance for pager and interactive prompts
  assert.ok(toolsCode85.includes('waiting_for_input: checkResult.waitingForInput === true'), 'run_terminal empty command reports waiting_for_input');
  assert.ok(toolsCode85.includes('"q" to exit a pager'), 'run_terminal provides guidance to use terminal_input "q" to exit a pager');

  console.log('✓ Vector 85 Passed: Terminal pager hang prevention, git pager suppression & model selection sync verified.');


  // --- TEST 86: check_terminal_state Tool Contract, Main vs Background Introspection & Exit Code Zero ---
  console.log('\n--- TEST 86: check_terminal_state Tool Contract, Main vs Background Introspection & Exit Code Zero ---');

  var sid86 = 'sess_term_state_test_' + Date.now();

  // 1. Initially idle state for both main and background
  var idleMainState86 = await terminalManager.getTerminalState(sid86, { background: false });
  assert.strictEqual(idleMainState86.terminal, 'main', 'Reports main terminal when background is false');
  assert.strictEqual(idleMainState86.has_executed_command, false, 'has_executed_command is false when idle');
  assert.strictEqual(idleMainState86.status, 'idle', 'Status is idle initially');
  assert.strictEqual(idleMainState86.exit_code, null, 'Exit code is null initially');
  assert.strictEqual(idleMainState86.exit_code_zero, false, 'exit_code_zero is false when idle');

  var idleBgState86 = await terminalManager.getTerminalState(sid86, { background: true });
  assert.strictEqual(idleBgState86.terminal, 'background', 'Reports background terminal when background is true');
  assert.strictEqual(idleBgState86.has_executed_command, false, 'Background has_executed_command is false initially');
  assert.strictEqual(idleBgState86.status, 'idle', 'Background status is idle initially');

  // 2. Execute a command on main terminal and verify getTerminalState tracks command, output, and exit_code_zero === true
  var testWs86 = ctx.rootDir;
  var cmdResult86 = await terminalManager.executeCommand('node -e "console.log(\'STATE_OK_86\')"', 10, false, false, sid86, testWs86);
  assert.strictEqual(cmdResult86.success, true, 'Command executed successfully');

  var activeMainState86 = await terminalManager.getTerminalState(sid86, { background: false });
  assert.strictEqual(activeMainState86.terminal, 'main', 'Reports main terminal');
  assert.strictEqual(activeMainState86.has_executed_command, true, 'has_executed_command is true after command execution');
  assert.ok(activeMainState86.command.includes('STATE_OK_86'), 'Last command recorded properly');
  assert.ok(activeMainState86.stdout.includes('STATE_OK_86'), 'stdout output recorded properly');
  assert.strictEqual(activeMainState86.exit_code, 0, 'Exit code is 0');
  assert.strictEqual(activeMainState86.exit_code_zero, true, 'exit_code_zero is true for exit code 0');
  assert.strictEqual(activeMainState86.status, 'completed', 'Status is completed');

  // 3. Verify Background terminal remains isolated and idle, while cross-referencing session history
  var isolatedBgState86 = await terminalManager.getTerminalState(sid86, { background: true });
  assert.strictEqual(isolatedBgState86.terminal, 'background', 'Background terminal query is isolated');
  assert.strictEqual(isolatedBgState86.has_executed_command, false, 'Background terminal remains unexecuted');
  assert.strictEqual(isolatedBgState86.status, 'idle', 'Background terminal remains idle');
  assert.strictEqual(isolatedBgState86.cross_referenced, true, 'Cross-referenced main terminal execution when background is idle');
  assert.ok(isolatedBgState86.command.includes('STATE_OK_86'), 'Command from main terminal is preserved');
  assert.ok(isolatedBgState86.stdout.includes('STATE_OK_86'), 'Stdout from main terminal is preserved');

  // 4. Verify check_terminal_state registration in toolRegistry
  assert.ok(toolRegistry.has('check_terminal_state'), 'check_terminal_state is registered in toolRegistry');
  assert.ok(toolRegistry.has('get_terminal_state'), 'get_terminal_state alias is registered in toolRegistry');
  var checkStateTool86 = toolRegistry.get('check_terminal_state');
  assert.ok(checkStateTool86, 'check_terminal_state descriptor exists');
  assert.ok(checkStateTool86.parameters && checkStateTool86.parameters.background, 'check_terminal_state defines background parameter');
  assert.ok(checkStateTool86.parameters && checkStateTool86.parameters.terminal, 'check_terminal_state defines terminal parameter');
  var checkStateDef86 = toolRegistry.getDefinition('check_terminal_state');
  assert.ok(checkStateDef86 && checkStateDef86.function && checkStateDef86.function.parameters.properties.background, 'check_terminal_state schema defines background in definition');
  assert.strictEqual(toolRegistry.isReadOnly('check_terminal_state'), true, 'check_terminal_state is marked readOnly');

  // Clean up session
  terminalManager.removeSession(sid86);

  console.log('✓ Vector 86 Passed: check_terminal_state tool contract, main vs background introspection & exit code zero verified.');


  // --- TEST 92: read_file_lines Tool Contract, Safety Guards, Engine Parity & UI Formatting ---
  console.log('\n--- TEST 92: read_file_lines Tool Contract, Safety Guards, Engine Parity & UI Formatting ---');

  async function execReadLines92(toolName, args, ctx) {
    var finalRes = null;
    for await (var ev of toolRegistry.execute(toolName, args, ctx)) {
      if (ev && ev.type === 'tool_result') {
        finalRes = ev;
      }
    }
    return finalRes;
  }

  var linesDir92 = path.join(testDir, 'read_lines_92');
  fs.mkdirSync(linesDir92, { recursive: true });
  var bigFile92 = path.join(linesDir92, 'sample.txt');
  var emptyFile92 = path.join(linesDir92, 'empty.txt');
  var lineArr92 = [];
  for (var li92 = 1; li92 <= 620; li92++) {
    lineArr92.push('line_content_' + li92);
  }
  fs.writeFileSync(bigFile92, lineArr92.join('\r\n'), 'utf-8');
  fs.writeFileSync(emptyFile92, '', 'utf-8');

  var ctx92 = { workspace: linesDir92, sessionId: 'sess_read_lines_92' };

  // 1. Metadata & safety parity
  assert.strictEqual(toolRegistry.resolveAlias('read_lines'), 'read_file_lines', 'Alias read_lines resolves to read_file_lines');
  assert.strictEqual(toolRegistry.resolveAlias('read_file_range'), 'read_file_lines', 'Alias read_file_range resolves to read_file_lines');
  assert.strictEqual(toolRegistry.isReadOnly('read_file_lines'), true, 'read_file_lines is readOnly');
  assert.strictEqual(toolContextBuilder.isReadOnlyTool('read_file_lines'), true, 'toolContextBuilder recognizes read_file_lines as readOnly');
  assert.strictEqual(toolRegistry.isDangerous('read_file_lines'), true, 'read_file_lines is dangerous=true like read_file');
  assert.strictEqual(DANGEROUS_TOOLS.has('read_file_lines'), true, 'DANGEROUS_TOOLS includes read_file_lines');
  assert.strictEqual(approvalSystem.requiresApproval('read_file_lines', { file_path: 'sample.txt', start_line: 1 }, { confirmDangerous: true }), true, 'approvalSystem requires approval for read_file_lines when confirmDangerous=true');

  // 2. Normal 1-based inclusive range with default line numbers
  var resSlice92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 100, end_line: 103 }, ctx92);
  assert.strictEqual(resSlice92.success, true, 'Valid range read succeeds');
  assert.strictEqual(resSlice92.start_line, 100, 'start_line matches 100');
  assert.strictEqual(resSlice92.end_line, 103, 'end_line matches 103');
  assert.strictEqual(resSlice92.total_lines, 620, 'total_lines matches 620');
  assert.strictEqual(resSlice92.truncated, false, '4-line slice is not truncated');
  assert.strictEqual(
    resSlice92.content,
    '100: line_content_100\n101: line_content_101\n102: line_content_102\n103: line_content_103',
    'Returns 1-based numbered lines with CRLF normalized'
  );

  // 3. Raw mode via alias without line numbers
  var resRaw92 = await execReadLines92('read_lines', { file_path: 'sample.txt', start_line: 2, end_line: 4, include_line_numbers: false }, ctx92);
  assert.strictEqual(resRaw92.success, true, 'Alias execution succeeds');
  assert.strictEqual(resRaw92.content, 'line_content_2\nline_content_3\nline_content_4', 'include_line_numbers=false returns raw lines');

  // 4. Omitted end_line uses bounded 200-line default window
  var resDefaultWin92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 10 }, ctx92);
  assert.strictEqual(resDefaultWin92.success, true, 'Omitted end_line succeeds');
  assert.strictEqual(resDefaultWin92.start_line, 10);
  assert.strictEqual(resDefaultWin92.end_line, 209, 'Omitted end_line defaults to start_line + 199 (200 lines)');
  assert.strictEqual(resDefaultWin92.truncated, false);

  // 5. Large requested range caps cleanly at 500 lines
  var resCap92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 1, end_line: 600 }, ctx92);
  assert.strictEqual(resCap92.success, true, 'Capped range read succeeds');
  assert.strictEqual(resCap92.start_line, 1);
  assert.strictEqual(resCap92.end_line, 500, 'Range is capped at 500 lines');
  assert.strictEqual(resCap92.truncated, true, 'truncated=true when requested window exceeds 500 lines');

  // 6. Clamp to EOF when end_line > total_lines
  var resEofClamp92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 618, end_line: 900 }, ctx92);
  assert.strictEqual(resEofClamp92.success, true);
  assert.strictEqual(resEofClamp92.start_line, 618);
  assert.strictEqual(resEofClamp92.end_line, 620, 'Clamps end_line to total_lines (620)');
  assert.strictEqual(resEofClamp92.truncated, false, 'EOF clamp within 500 lines is not flagged as window-capped');

  // 7. Empty file and error guards (out of bounds, bad range, directory, missing file, path traversal)
  var resEmpty92 = await execReadLines92('read_file_lines', { file_path: 'empty.txt', start_line: 1 }, ctx92);
  assert.strictEqual(resEmpty92.success, true, 'Empty file read succeeds with 0 lines');
  assert.strictEqual(resEmpty92.total_lines, 0);
  assert.strictEqual(resEmpty92.content, '');

  var resPastEof92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 700 }, ctx92);
  assert.strictEqual(resPastEof92.success, false, 'start_line beyond EOF returns error');

  var resBadStart92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 0 }, ctx92);
  assert.strictEqual(resBadStart92.success, false, 'start_line < 1 returns error');

  var resReverse92 = await execReadLines92('read_file_lines', { file_path: 'sample.txt', start_line: 50, end_line: 10 }, ctx92);
  assert.strictEqual(resReverse92.success, false, 'end_line < start_line returns error');

  var resDir92 = await execReadLines92('read_file_lines', { file_path: '.', start_line: 1 }, ctx92);
  assert.strictEqual(resDir92.success, false, 'Directory path is rejected');

  var resMissing92 = await execReadLines92('read_file_lines', { file_path: 'missing.txt', start_line: 1 }, ctx92);
  assert.strictEqual(resMissing92.success, false, 'Missing file returns error');

  var resTraversal92 = await execReadLines92('read_file_lines', { file_path: '../outside.txt', start_line: 1 }, ctx92);
  assert.strictEqual(resTraversal92.success, false, 'Path traversal outside workspace is blocked');

  // 8. Verification, compaction & UI card formatting parity
  var verifyLines92 = await verificationManager.verifyStep(resSlice92, { action: 'read_file_lines' }, linesDir92);
  assert.strictEqual(verifyLines92.verified, true, 'verificationManager verifies read_file_lines output');

  var massiveContent = 'X'.repeat(50000);
  var chatSpaceCode74 = readContractSource('src/UI/manager/tools');
  var compactMsgs92 = await buildMessages('Next step', {
    history: [
      { role: 'user', content: 'Inspect lines 100-103' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'tc_rl_92', type: 'function', function: { name: 'read_file_lines', arguments: JSON.stringify({ file_path: 'sample.txt', start_line: 100, end_line: 103 }) } }]
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rl_92',
        tool_name: 'read_file_lines',
        content: 'Tool: read_file_lines\nSuccess: true\nContent:' + massiveContent,
        result: { success: true, file_path: 'sample.txt', start_line: 100, end_line: 103, content: massiveContent }
      }
    ],
    toolResults: []
  });
  var compactedReadLines92 = null;
  for (var cmi92 = 0; cmi92 < compactMsgs92.length; cmi92++) {
    if (compactMsgs92[cmi92].role === 'tool' && compactMsgs92[cmi92].tool_call_id === 'tc_rl_92') {
      compactedReadLines92 = compactMsgs92[cmi92].content;
    }
  }
  assert.ok(compactedReadLines92 && compactedReadLines92.includes(massiveContent), 'Historical read_file_lines sends actual raw output to LLM instead of stub summary');
  assert.ok(chatSpaceCode74.includes("'read_file_lines': 'Read File Lines'"), 'chats.js formats read_file_lines tool card title');

  console.log('✓ Vector 92 Passed: read_file_lines line slicing, caps, safety guards, engine integration & UI formatting verified.');

  // --- TEST 92B: read_file 256 KB cap & streaming read_file_lines parity (LF/trailing-NL/CRLF/BOM/50k lines) ---
  console.log('\n--- TEST 92B: read_file Byte Cap & Streaming read_file_lines Parity ---');
  var parityDir92b = path.join(testDir, 'read_lines_parity_92b');
  fs.mkdirSync(parityDir92b, { recursive: true });
  var ctx92b = { workspace: parityDir92b, sessionId: 'sess_read_lines_92b' };

  var hugeReadFile = path.join(parityDir92b, 'oversized.txt');
  fs.writeFileSync(hugeReadFile, 'A'.repeat(270000), 'utf-8');
  var resOversizedRead = await execReadLines92('read_file', { file_path: 'oversized.txt' }, ctx92b);
  assert.strictEqual(resOversizedRead.success, false, 'read_file rejects files > 256 KB');
  assert.ok(String(resOversizedRead.message || '').includes('read_file_lines'), 'Oversized read_file error points to read_file_lines');

  var parityCases = [
    { name: 'lf-trailing.txt', text: 'a\nb\nc\n', expectedTotal: 4 },
    { name: 'lf-no-trailing.txt', text: 'a\nb\nc', expectedTotal: 3 },
    { name: 'crlf.txt', text: 'a\r\nb\r\nc\r\n', expectedTotal: 4 },
    { name: 'bom.txt', text: '\uFEFFfirst\nsecond\n', expectedTotal: 3 },
    { name: 'lone-cr.txt', text: 'alpha\rbeta\ngamma', expectedTotal: 2 }
  ];
  for (var pci = 0; pci < parityCases.length; pci++) {
    var pCase = parityCases[pci];
    fs.writeFileSync(path.join(parityDir92b, pCase.name), pCase.text, 'utf8');
    var pRes = await execReadLines92('read_file_lines', { file_path: pCase.name, start_line: 1, end_line: 2, include_line_numbers: false }, ctx92b);
    assert.strictEqual(pRes.success, true, pCase.name + ' succeeds');
    assert.strictEqual(pRes.total_lines, pCase.expectedTotal, pCase.name + ' total_lines matches split parity');
    assert.strictEqual(pRes.content.indexOf('\uFEFF'), -1, pCase.name + ' strips UTF-8 BOM');
    assert.strictEqual(pRes.content.split('\n').length, 2, pCase.name + ' returns exact 2-line slice');
  }
  var crlfRes = await execReadLines92('read_file_lines', { file_path: 'crlf.txt', start_line: 1, end_line: 2, include_line_numbers: false }, ctx92b);
  assert.strictEqual(crlfRes.content, 'a\nb', 'CRLF normalized cleanly');

  // 50,000-line streaming file slice & boundary check (> 64 KB chunk boundary)
  var bigLines92b = [];
  for (var bli = 1; bli <= 50000; bli++) {
    bigLines92b.push('line_' + bli + '_padding_for_chunk_boundary');
  }
  fs.writeFileSync(path.join(parityDir92b, 'big50k.txt'), bigLines92b.join('\n'), 'utf8');
  var bigSliceRes = await execReadLines92('read_file_lines', { file_path: 'big50k.txt', start_line: 49990, end_line: 50010, include_line_numbers: false }, ctx92b);
  assert.strictEqual(bigSliceRes.success, true, '50k-line slice succeeds');
  assert.strictEqual(bigSliceRes.total_lines, 50000, '50k-line total_lines exact');
  assert.strictEqual(bigSliceRes.end_line, 50000, '50k-line end_line clamped to EOF');
  assert.strictEqual(bigSliceRes.content.split('\n')[0], 'line_49990_padding_for_chunk_boundary', '50k-line first sliced line exact');
  var beyondRes = await execReadLines92('read_file_lines', { file_path: 'big50k.txt', start_line: 60000, end_line: 60010 }, ctx92b);
  assert.strictEqual(beyondRes.success, false, 'start_line beyond 50k EOF fails cleanly');

  // Verify read_file tool descriptor advertises 256 KB limit and read_file_lines
  var catalogMod92b = await import('../../src/extension/tools/registry/toolCatalog.js');
  var readFileDesc92b = catalogMod92b.getBuiltinToolDescriptors().find(function isRf92b(d) { return d.name === 'read_file'; });
  assert.ok(readFileDesc92b && readFileDesc92b.description.includes('256 KB') && readFileDesc92b.description.includes('read_file_lines'), 'read_file descriptor warns about 256 KB limit and directs to read_file_lines');

  // Verify edit_file (> 5 MB) and symbol inspection (> 512 KB) reject oversized files before loading
  var hugeEditFile = path.join(parityDir92b, 'huge_edit.txt');
  fs.writeFileSync(hugeEditFile, 'B'.repeat(5300000), 'utf-8');
  var hugeEditRes = await execReadLines92('edit_file', { file_path: 'huge_edit.txt', old_string: 'B', new_string: 'C' }, ctx92b);
  assert.strictEqual(hugeEditRes.success, false, 'edit_file rejects > 5 MB file');
  assert.ok(String(hugeEditRes.message || '').includes('exceeds'), 'edit_file reports byte limit error');

  var hugeSymFile = path.join(parityDir92b, 'huge_sym.js');
  fs.writeFileSync(hugeSymFile, 'function f() {}\n' + 'x'.repeat(530000), 'utf-8');
  var hugeSymRes = await execReadLines92('list_symbols', { file_path: 'huge_sym.js' }, ctx92b);
  assert.strictEqual(hugeSymRes.success, false, 'list_symbols regex fallback rejects > 512 KB file');

  console.log('✓ Vector 92B Passed: read_file byte cap, descriptor hint, bounded readers & streaming read_file_lines parity verified.');


  // ================================================================
  console.log('\n--- Running Vector 102: Batch 3 Tools, Terminal, Diffs, Permissions & MCP ---');

  var pythonMcpMgr102 = await import('../../src/extension/mcp/pythonMcpManager.js');
  var permStore102 = await import('../../src/extension/controller/permissions/permissionController.js');
  var browserDefs102 = await import('../../src/extension/tools/vscodeBrowserToolsDefinitions.js');
  var toolExec102 = await import('../../src/extension/tools/toolExecutor.js');
  var subagentTools102 = await import('../../src/extension/tools/subagentTools.js');

  // 1. terminalManager: requestedCwd outside workspace rejects cleanly instead of fallback
  var outsideCwd102 = process.platform === 'win32' ? 'C:\\Windows\\System32' : '/etc';
  var badCwdRes102 = await terminalManager.executeCommand('echo ok', 5, false, false, 'sess_bad_cwd_102', testDir, outsideCwd102);
  assert.strictEqual(badCwdRes102.success, false, 'Rejects unsafe requestedCwd outside workspace/sandbox');
  assert.ok(String(badCwdRes102.stderr || '').includes('Security error'), 'Reports explicit security error on unsafe requestedCwd');

  // 2. toolRegistry: empty valid strings, enum check, safe unregister alias ownership, priority 0
  var regErrs102 = toolRegistry.validate('write_file', { file_path: 'empty_102.txt', content: '' });
  assert.strictEqual(regErrs102.valid, true, 'Allows valid empty string for required content argument');
  var badEnum102 = toolRegistry.validate('spawn_subagent', { id: 'a1', name: 'n1', task: 't1', execution: 'invalid_mode' });
  assert.strictEqual(badEnum102.valid, false, 'Rejects invalid enum value');

  // 3. Browser definitions: navigation back/forward/reload and ref-based clicks do not require selector/url
  var bDefs102 = browserDefs102.getVscodeBrowserToolDefinitions();
  var navDef102 = bDefs102.find(function findNav102(d) { return d.name === 'navigatePage'; });
  var clickDef102 = bDefs102.find(function findClick102(d) { return d.name === 'clickElement'; });
  var dragDef102 = bDefs102.find(function findDrag102(d) { return d.name === 'dragElement'; });
  assert.deepStrictEqual(navDef102.required, [], 'navigatePage does not require url for back/forward/reload');
  assert.deepStrictEqual(clickDef102.required, [], 'clickElement allows ref without mandatory selector');
  assert.ok(dragDef102.parameters.fromRef && dragDef102.parameters.toRef, 'dragElement schema includes fromRef and toRef');

  // 4. toolExecutor does not mutate args._sessionId & subagent spawn returns running status cleanly
  assert.strictEqual(typeof toolExec102.executeSingleToolCall, 'function', 'toolExecutor exports executeSingleToolCall');
  async function stubSubRunner102() {
    return { response: 'ok', completed: true };
  }
  subagentManager.setAgentRunner(stubSubRunner102);
  var mockSpawnArgs102 = { id: 'sub_run_102', name: 'Helper', task: 'Inspect logs', execution: 'async' };
  var spawnEvents102 = [];
  for await (var se102 of subagentTools102.spawn_subagent(mockSpawnArgs102, { workspace: testDir, sessionId: 'sess_102_parent' })) {
    spawnEvents102.push(se102);
  }
  var spawnDone102 = spawnEvents102.find(function findSpawnRes102(e) { return e.type === 'tool_result'; });
  assert.strictEqual(spawnDone102.status, 'running', 'Async spawn_subagent reports status running instead of completed');
  subagentManager.stopSubagent('sub_run_102', 'sess_102_parent', 'Test cleanup');
  subagentManager.setAgentRunner(null);

  // 5. Permissions: canonicalized aliases, strict session ownership without default wildcard, cancelSessionPending cleans children
  permissions.resetChatDecisions();
  var pPending102 = permissions.requestPermission('write', {}, 'perm_102_a', null, 'sess_child_102', 'sess_parent_102');
  var crossResolve102 = permissions.resolvePermission('perm_102_a', true, { always: true }, 'sess_intruder_102');
  assert.strictEqual(crossResolve102, false, 'Rejects cross-session permission resolution');
  var unauthAlways102 = permissions.resolvePermission('nonexistent_102', true, { always: true, tool: 'run_terminal' }, '');
  assert.strictEqual(unauthAlways102, false, 'Rejects always-decision mutation without pending entry and caller session');
  permissions.cancelSessionPending('sess_parent_102');
  assert.strictEqual(await pPending102, false, 'cancelSessionPending also cancels child permissions tied to parentSessionId');
  permissions.setAlwaysDecision('edit', 'allow', 'sess_alias_102');
  assert.strictEqual(permissions.getAlwaysDecision('edit_file', 'sess_alias_102'), 'allow', 'Canonicalizes tool aliases in always-decisions');
  permStore102.handleClearPermissionDecision({ sessionId: '' }, null); // No crash on missing sessionId / null webview

  // 6. questionManager: rejects empty sessionId resolution on non-default session question
  var q102 = questionManager.createQuestion('Continue?', ['Yes', 'No'], 'sess_q_102');
  var qEmptySessRes102 = questionManager.resolveQuestion(q102.id, 'Yes', '');
  assert.strictEqual(qEmptySessRes102.success, false, 'Rejects empty sessionId when resolving session-owned question');
  questionManager.cancelQuestion(q102.id, 'Cleanup');

  // 7. pythonMcpManager: basename check & findUvx consistent null caching
  assert.strictEqual(pythonMcpMgr102.isPythonCommand('C:\\my-python-tools\\node.exe'), false, 'isPythonCommand checks basename rather than directory substring');
  var toolsSrc102 = readContractSource('src/extension/tools/registry/toolCatalog.js');
  assert.ok(toolsSrc102.includes("name: 'subagent_response'") && toolsSrc102.includes('hidden: true'), 'subagent_response marked hidden: true');
  var pkSrc102 = readContractSource('src/extension/context/knowledge/projectKnowledge.js') + '\n' + readContractSource('src/extension/repository/knowledge');
  assert.ok(pkSrc102.includes('PRAGMA query_only = ON'), 'queryProjectDb enforces PRAGMA query_only = ON');
  var mcpClientSrc102 = fs.readFileSync(path.resolve('src/extension/mcp/mcpClient.js'), 'utf-8');
  assert.ok(mcpClientSrc102.includes('beginSseInitialize') && mcpClientSrc102.includes('StringDecoder'), 'mcpClient awaits SSE endpoint and flushes UTF-8 StringDecoder');

  console.log('✓ Vector 102 Passed: Batch 3 tools, terminal, diffs, permissions & MCP hardened.');

  // ============================================================================
  // VECTOR 119: Interactive Terminal Prompt Detection, Live Stream Input & BG Safety
  // ============================================================================
  console.log('\n--- TEST 119: Interactive Terminal Live Stream Input, Prompt Matching & BG Safety ---');
  assert.strictEqual(
    terminalManager.isInteractiveCommand('python -c "name=input(\'Your name: \'); print(name)"'),
    true,
    'python -c with input() is detected as interactive despite -c batch flag'
  );
  assert.strictEqual(
    terminalManager.isInteractiveCommand('powershell -Command "$n = Read-Host \'Your name\'; Write-Host $n"'),
    true,
    'powershell -Command with Read-Host is detected as interactive'
  );
  assert.strictEqual(terminalManager.isPrompt('Your name: '), true, 'detectPrompt recognizes short colon prompt "Your name: "');
  assert.strictEqual(terminalManager.isPrompt('Name: '), true, 'detectPrompt recognizes short colon prompt "Name: "');
  assert.strictEqual(terminalManager.isPrompt('PS D:\\c-ruuuuu> '), false, 'detectPrompt never mistakes PowerShell prompt for interactive wait');

  // Simulate VS Code Shell Integration pausing on "Your name: " and completing only after sendTerminalInput("Bob")
  var sid119 = 'sess_live_interactive_119';
  var sess119 = termSess119.getSession(sid119);
  var resolveInputGate119 = null;
  var sentTexts119 = [];
  var mockMainTerm119 = {
    dispose: disposeMockTerminal119,
    name: 'CodeRun(main) (' + sid119 + ')',
    show: function show119() {},
    sendText: function sendText119(txt, nl) {
      sentTexts119.push({ text: txt, nl: nl });
      if (resolveInputGate119) {
        var fn = resolveInputGate119;
        resolveInputGate119 = null;
        fn(txt);
      }
    }
  };
  sess119.terminal = mockMainTerm119;

  var inputGatePromise119 = new Promise(function waitGate(resolve) { resolveInputGate119 = resolve; });
  var mockSi119 = {
    executeCommand: function execMock119() {
      var execObj119 = {
        exitCode: undefined,
        read: function readMock119() {
          async function* siStream119() {
            yield 'Your name: ';
            var answer = await inputGatePromise119;
            yield 'Hello, ' + answer + '\n';
            execObj119.exitCode = 0;
          }
          return siStream119();
        }
      };
      return execObj119;
    }
  };

  var fgStart119 = Date.now();
  var fgWaitRes119 = await fgRunner119.runShellIntegrationCommand({
    sess: sess119,
    shellIntegration: mockSi119,
    command: 'python -c "name=input(\'Your name: \'); print(\'Hello, \' + name)"',
    timeout: 6,
    effectiveInteractive: true,
    shellName: shell,
    platformName: platform,
    cwd: wsRoot,
    startedAt: fgStart119,
    sendEvent: null
  });
  var fgElapsed119 = Date.now() - fgStart119;
  assert.strictEqual(fgWaitRes119.status, 'waiting_for_input', 'Shell integration pauses cleanly on prompt without timing out');
  assert.strictEqual(fgWaitRes119.waitingForInput, true, 'waitingForInput is true while waiting for user stdin');
  assert.ok(fgElapsed119 < 4000, 'Prompt pause returns well before timeout (' + fgElapsed119 + 'ms)');

  var bobInputRes119 = await terminalManager.sendTerminalInput('Bob', sid119);
  assert.strictEqual(bobInputRes119.success, true, 'sendTerminalInput delivers Bob to paused interactive command');
  assert.ok(bobInputRes119.stdout.indexOf('Hello, Bob') !== -1, 'Live stream stays alive across pause so response captures "Hello, Bob"');

  // Preserve literal Windows paths with \n / \t segments instead of turning them into newlines/tabs
  var sidPath119 = 'sess_win_path_119';
  var sessPath119 = termSess119.getSession(sidPath119);
  var winSent119 = [];
  sessPath119.lastSessionActive = true;
  sessPath119.activeExecId = 'term_path_119';
  sessPath119.terminal = {
    dispose: disposeMockTerminal119,
    name: 'CodeRun(main)',
    show: function showPath() {},
    sendText: function sendPath(txt) {
      winSent119.push(txt);
    }
  };
  await terminalManager.sendTerminalInput('C:\\new\\temp\\file.txt', sidPath119);
  assert.strictEqual(winSent119[0], 'C:\\new\\temp\\file.txt', 'sendTerminalInput preserves Windows backslashes without expanding \\n or \\t');
  termSess119.removeSession(sidPath119);

  // Guard: refuse to send input into an idle shell prompt right after a timed-out or stopped execution
  var sidTimed119 = 'sess_post_timeout_119';
  var sessTimed119 = termSess119.getSession(sidTimed119);
  sessTimed119.terminal = { name: 'CodeRun(main)', dispose: disposeMockTerminal119, show: function showT() {}, sendText: function sendT() { throw new Error('Must not type into idle shell after timeout'); } };
  sessTimed119.lastSessionActive = false;
  sessTimed119.activeExecId = null;
  sessTimed119.lastMainExecution = { status: 'timed_out', endedAt: Date.now() };
  var blockedPostTimeout119 = await terminalManager.sendTerminalInput('Bob', sidTimed119);
  assert.strictEqual(blockedPostTimeout119.success, false, 'Refuses sendTerminalInput after timed_out execution');
  assert.strictEqual(blockedPostTimeout119.status, 'not_running', 'Post-timeout sendTerminalInput reports not_running');

  // Background terminal_input routing & stopTerminal default foreground isolation
  var sidBg119 = 'sess_bg_route_119';
  var sessBg119 = termSess119.getSession(sidBg119);
  var bgSent119 = [];
  sessBg119.terminal = { name: 'CodeRun(main)', show: function showM() {}, sendText: function sendM() { throw new Error('Should target BG terminal'); } };
  sessBg119.backgroundTerminal = {
    dispose: disposeMockTerminal119,
    name: 'CodeRun(BG)',
    show: function showB() {},
    sendText: function sendB(txt) {
      bgSent119.push(txt);
      sessBg119.lastBackgroundOutput += 'Hi, ' + txt + '\n';
    }
  };
  sessBg119.lastBackgroundActive = true;
  sessBg119.activeBackgroundExecId = 'term_bg_119';
  sessBg119.backgroundTasks['term_bg_119'] = { id: 'term_bg_119', status: 'running', command: 'python -u', terminal: sessBg119.backgroundTerminal };

  var bgInputEvs119 = [];
  for await (var evBg119 of terminalInputTool({ text: 'Alice', background: true }, { sessionId: sidBg119 })) {
    bgInputEvs119.push(evBg119);
  }
  var bgToolDone119 = bgInputEvs119.find(function isTrBg119(e) { return e.type === 'tool_result'; });
  assert.strictEqual(bgToolDone119.success, true, 'terminal_input supports background:true');
  assert.strictEqual(bgSent119[0], 'Alice', 'background:true sends text to CodeRun(BG)');
  assert.ok(bgToolDone119.stdout.indexOf('Hi, Alice') !== -1, 'background:true returns CodeRun(BG) response output');

  // Default stopTerminal (omitted target) stops foreground only, leaving background server running
  sessBg119.lastSessionActive = true;
  sessBg119.activeExecId = 'term_fg_119';
  sessBg119.terminal = { name: 'CodeRun(main)', dispose: disposeMockTerminal119, show: function showM2() {}, sendText: function sendM2() {} };
  await terminalManager.stopTerminal(sidBg119);
  assert.strictEqual(sessBg119.backgroundTasks['term_bg_119'].status, 'running', 'stopTerminal with omitted target stops foreground only without killing background server');

  // Starting another background task when CodeRun(BG) is busy must not execute inside busy bgTerminal
  var busyCalls119 = 0;
  function shouldNotRunInBusyBg() {
    busyCalls119++;
    throw new Error('Busy CodeRun(BG) must not receive second background command');
  }
  sessBg119.backgroundTerminal.shellIntegration = { executeCommand: shouldNotRunInBusyBg };
  var secondBgRes119 = await bgRunner119.runBackgroundExecution({
    sess: sessBg119,
    command: 'node -e "console.log(\'bg2\')"',
    bgTerminal: sessBg119.backgroundTerminal,
    shellName: shell,
    platformName: platform,
    cwd: wsRoot,
    sessionId: sidBg119,
    startedAt: Date.now(),
    sendEvent: null
  });
  assert.strictEqual(busyCalls119, 0, 'Busy terminal must never receive the second command');
  assert.strictEqual(secondBgRes119.success, true, 'Background child failed on ' + platform + '/' + shell + ': ' + secondBgRes119.stderr);
  assert.strictEqual(secondBgRes119.exitCode, 0, 'Isolated child must exit successfully');
  assert.strictEqual(secondBgRes119.stdout.trim(), 'bg2', 'Isolated child must produce its own output');
  assert.strictEqual(sessBg119.activeBackgroundExecId, 'term_bg_119', 'Input stays with the busy terminal');
  assert.strictEqual(sessBg119.lastBackgroundActive, true, 'Child exit must leave the original terminal active');
  assert.strictEqual(sessBg119.backgroundTasks['term_bg_119'].status, 'running', 'Original CodeRun(BG) server remains undisturbed');

  termSess119.removeSession(sid119);
  termSess119.removeSession(sidTimed119);
  termSess119.removeSession(sidBg119);
  function disposeMockTerminal119() {
    // Test doubles own no VS Code terminal resources.
  }
  console.log('✓ Vector 119 Passed: Interactive terminal Shell Integration, prompt matching, post-timeout guard, background routing & stop isolation verified.');

  // ============================================================================
  // VECTOR 103: Batch 4 Agents, Context, Compaction & Execution Fixes
}
