// ==========================================
// RELOAD PARITY & REMEDIATION SUITE (TESTS 106-107)
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as ps from '../../src/extension/tools/pathSecurity.js';
import * as dm from '../../src/extension/tools/diffManager.js';
import * as pds from '../../src/extension/repository/permissions/permissionDecisionStore.js';
import * as prh from '../../src/extension/tools/shared/permissionRecordHelper.js';
import * as csm from '../../src/extension/manager/chats/conversationSchemaMigrator.js';
import * as mur from '../../src/extension/manager/media/mediaUriRewriter.js';
import * as mmr from '../../src/extension/repository/mcp/mcpMemoryRepo.js';
import * as mms from '../../src/extension/manager/mcp/mcpMemoryScopeService.js';
import * as bcp from '../../src/extension/context/workspace/browserContextProvider.js';
import * as bs from '../../src/extension/manager/browser/browserState.js';
import * as sgs from '../../src/extension/manager/agent/summaryGroundingService.js';
import * as uhm from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as hs from '../../src/extension/manager/agent/historySync.js';
import * as cbg from '../../src/extension/manager/agent/contextBudgetGuard.js';
import * as tal from '../../src/extension/tools/shared/toolActionLogHelper.js';
import * as thu from '../../src/extension/manager/terminal/terminalHistoryUpdater.js';
import * as shu from '../../src/extension/agents/subagents/subagentHistoryUpdater.js';
import * as csr from '../../src/extension/manager/chats/conversationStatusReconciler.js';
import * as tcCtrl from '../../src/extension/manager/terminal/terminalControls.js';
import * as tss from '../../src/extension/manager/terminal/sessionStore.js';
import * as tcc from '../../src/extension/tools/shared/toolConcurrencyClassifier.js';
import * as sp from '../../src/extension/context/knowledge/symbolParser.js';
import * as tua from '../../src/extension/manager/agent/toolUsageAudit.js';
import * as sel from '../../src/extension/manager/agent/sideEffectLedger.js';
import * as voh from '../../src/extension/manager/agent/visualObservationHelper.js';
import * as lel from '../../src/extension/manager/agent/liveExecutionLedger.js';
import * as ce from '../../src/extension/agents/prompt/contextEngine.js';
import * as bis from '../../src/extension/manager/browser/browserInteractionService.js';
import * as bState from '../../src/extension/manager/browser/browserState.js';
import * as vscodeMock111 from 'vscode';
import * as mus from '../../src/UI/manager/media/mediaUriSanitizer.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as sm from '../../src/extension/context/knowledge/searchManager.js';
import { writeFileTool } from '../../src/extension/tools/fs/writeFile.js';
import { editFileTool } from '../../src/extension/tools/fs/editFile.js';
import { patchFileTool } from '../../src/extension/tools/fs/patchFile.js';
import { findInFilesTool } from '../../src/extension/tools/search/findInFiles.js';
import { buildMessages } from '../../src/extension/agents/prompt/promptBuilder.js';
import * as pth113 from '../../src/UI/manager/dashboard/preserveToolHistoryFields.js';
import * as convSvc113 from '../../src/extension/manager/chats/conversationsService.js';
import * as hh113 from '../../src/extension/manager/chats/hydrateChatHistoryFromStorage.js';
import { ensureToolsRegistered, createVmMockElement } from '../helpers/testEnv.js';

function openHistoryGroups(list, details) {
  assert.equal(list.querySelectorAll('.cr-tool-card').length, 0);
  for (var group of list.querySelectorAll('.cr-tool-group')) {
    group.open = true;
    group.dispatchEvent({ type: 'toggle' });
  }
  assert.equal(list.querySelectorAll('.cr-tool-card-body').length, 0);
  for (var card of list.querySelectorAll('.cr-tool-card')) {
    assert.equal(card.open, false);
    if (!details) continue;
    card.open = true;
    card.dispatchEvent({ type: 'toggle' });
  }
}

// Create recursive DOM mock element with classList.contains and deep descendant query helpers
function createDeepMockElement(tagName, className) {
  var el = createVmMockElement(tagName, className);
  var classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  el.classList = {
    add: function addCls(cls) {
      classSet.add(cls);
      el.className = Array.from(classSet).join(' ');
    },
    remove: function remCls(cls) {
      classSet.delete(cls);
      el.className = Array.from(classSet).join(' ');
    },
    toggle: function togCls(cls) {
      if (classSet.has(cls)) classSet.delete(cls);
      else classSet.add(cls);
      el.className = Array.from(classSet).join(' ');
    },
    contains: function hasCls(cls) {
      return classSet.has(cls);
    }
  };
  el.insertBefore = function insertChildBefore(newChild, refChild) {
    if (!newChild) return newChild;
    newChild.parentNode = el;
    var idx = refChild ? el.children.indexOf(refChild) : -1;
    if (idx === -1) {
      el.children.push(newChild);
    } else {
      el.children.splice(idx, 0, newChild);
    }
    return newChild;
  };
  el.querySelector = function queryDeepFirst(sel) {
    var list = el.querySelectorAll(sel);
    return list.length ? list[0] : null;
  };
  el.querySelectorAll = function queryDeepAll(sel) {
    var results = [];
    function visit(node) {
      if (!node || !node.children) return;
      for (var i = 0; i < node.children.length; i++) {
        var ch = node.children[i];
        var cls = String(ch.className || '');
        var tag = String(ch.tagName || '').toLowerCase();
        var matched = false;
        if (sel === 'details') matched = tag === 'details';
        else if (sel.charAt(0) === '.') {
          var targetCls = sel.slice(1);
          matched = cls.split(/\s+/).indexOf(targetCls) !== -1;
        }
        if (matched) results.push(ch);
        visit(ch);
      }
    }
    visit(el);
    return results;
  };
  return el;
}

// Verify schema migration, diff/permission capture, media URI rewriting, and loadHistory UI parity
async function verifyReloadParityAndPersistence(ctx) {
  console.log('--- TEST 106: GlobalStorage v2 Migration, Diff/Permission Capture, Media Rewriting & Reload UI Parity ---');
  var testWs = path.join(ctx.testDir, 'reload_parity_ws');
  fs.mkdirSync(testWs, { recursive: true });

  // 1. Verify schema v2 migration upgrades legacy tool messages
  var legacyJson = JSON.stringify([
    {
      id: 'conv_legacy_106',
      title: 'Legacy Chat',
      messages: [
        { role: 'user', content: 'run test' },
        { role: 'tool', tool_call_id: 'call_perm_1', tool_name: 'run_terminal', content: 'Permission denied by user.' }
      ]
    }
  ]);
  var migratedList = JSON.parse(csm.migrateConversationsPayload(legacyJson));
  assert.strictEqual(migratedList[0].schemaVersion, csm.CURRENT_CHAT_SCHEMA_VERSION, 'Migrated conversation carries current schemaVersion');
  assert.strictEqual(migratedList[0].messages[1].result.permissionRecord.decision, 'deny', 'Legacy denial string migrates to permissionRecord');

  // 2. Verify write_file, edit_file, and patch_file share diffRequestHelper (with agentId + diffSnapshot)
  var fileEvents = [];
  var samplePath = 'sample_parity.js';
  var toolsToVerify = [
    { fn: writeFileTool, args: { file_path: samplePath, content: 'var a = 1;\nvar b = 2;\n' } },
    { fn: editFileTool, args: { file_path: samplePath, old_string: 'var b = 2;', new_string: 'var b = 3;' } },
    { fn: patchFileTool, args: { file_path: samplePath, patches: [{ find: 'var a = 1;', replace: 'var a = 10;' }] } }
  ];
  var snapshots = {};
  for (var ti = 0; ti < toolsToVerify.length; ti++) {
    var entry = toolsToVerify[ti];
    var subCtx = {
      workspace: testWs,
      sessionId: 'sess_sub_106',
      agentId: 'agent_sub_106',
      parentAgentId: 'agent_root_106',
      parentSessionId: 'sess_root_106',
      rootSessionId: 'sess_root_106',
      agentName: 'Parity Worker',
      agentType: 'subagent'
    };
    var gen = entry.fn(entry.args, subCtx);
    var step = await gen.next();
    while (!step.done) {
      var ev = step.value;
      fileEvents.push(ev);
      if (ev && ev.type === 'request_diff') {
        assert.strictEqual(ev.agentId, 'agent_sub_106', ev.tool + ' emits agentId on request_diff');
        assert.strictEqual(ev.parentAgentId, 'agent_root_106', ev.tool + ' emits parentAgentId on request_diff');
        assert.strictEqual(ev.parentSessionId, 'sess_root_106', ev.tool + ' emits parentSessionId on request_diff');
        ev.deferred.resolve({ accepted: true });
      }
      if (ev && ev.type === 'tool_result') {
        assert.strictEqual(ev.success, true, ev.tool + ' succeeds');
        assert.ok(ev.diffSnapshot && ev.diffSnapshot.diffId, ev.tool + ' returns diffSnapshot');
        assert.strictEqual(ev.diffSnapshot.status, 'approved', ev.tool + ' records approved status in diffSnapshot');
        snapshots[ev.tool] = ev.diffSnapshot;
      }
      step = await gen.next();
    }
  }
  assert.strictEqual(snapshots.write_file.isNewFile, true, 'write_file snapshot tracks isNewFile');
  assert.strictEqual(snapshots.edit_file.isNewFile, false, 'edit_file snapshot tracks isNewFile=false');
  assert.ok(snapshots.patch_file.new_content.indexOf('var a = 10;') !== -1, 'patch_file snapshot retains patched content');

  // 3. Verify permissionRecordHelper attaches stored Always/Auto outcomes cleanly
  pds.recordCallOutcome('call_perm_always_106', { decision: 'always-allow', always: true, autoResolved: false });
  var permAttached = prh.attachPermissionRecord({ success: true }, {
    toolCallId: 'call_perm_always_106',
    toolName: 'run_terminal',
    args: { command: 'npm test' },
    approved: true
  });
  assert.strictEqual(permAttached.permissionRecord.decision, 'always-allow', 'permissionRecord preserves always-allow');

  // 4. Verify mediaResultRewriter rewrites nested tool result.media & markdown paths on reload
  var shotDiskPath = 'media/shot_106.png';
  var convForUri = JSON.stringify([
    {
      id: 'conv_media_106',
      schemaVersion: 2,
      messages: [
        { role: 'user', content: 'take shot' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'tc_shot_1', type: 'function', function: { name: 'screenshotPage', arguments: '{}' } }]
        },
        {
          role: 'tool',
          tool_call_id: 'tc_shot_1',
          tool_name: 'screenshotPage',
          content: '![Browser Screenshot](' + shotDiskPath + ')',
          result: {
            success: true,
            content: '![Browser Screenshot](' + shotDiskPath + ')',
            media: { type: 'image', filePath: shotDiskPath, filename: 'shot_106.png' }
          }
        }
      ]
    }
  ]);
  var mockWebview = {
    asWebviewUri: function mockAsWebviewUri(uri) {
      return {
        toString: function uriToString() {
          return 'vscode-webview://mock/' + path.basename(uri.fsPath);
        }
      };
    }
  };
  var media106 = await import('../../src/extension/media/mediaManager.js');
  var previousRoot106 = media106.getDefaultMediaStoragePath();
  media106.setDefaultMediaStoragePath(path.join(testWs, 'media'));
  try {
    var rewrittenConvs = JSON.parse(mur.convertStoredConversationsToWebviewUris(mockWebview, convForUri));
  } finally {
    media106.setDefaultMediaStoragePath(previousRoot106);
  }
  var reloadedShotTool = rewrittenConvs[0].messages[2];
  assert.strictEqual(reloadedShotTool.result.media.webviewUri, 'vscode-webview://mock/shot_106.png', 'Nested result.media.filePath converts to webviewUri on load');
  assert.ok(reloadedShotTool.result.content.indexOf('vscode-webview://mock/shot_106.png') !== -1, 'Nested result.content markdown converts to webviewUri on load');

  // 5. Verify loadHistory renders diff cards + undo bars, permission badges, pending turns, and expanded screenshot cards
  var origWin = globalThis.window;
  var origDoc = globalThis.document;
  var origCss = globalThis.CSS;
  var origRaf = globalThis.requestAnimationFrame;

  var mockMsgList = createDeepMockElement('div', 'cr-msg-list');
  globalThis.document = {
    createElement: function createElMock(tag) { return createDeepMockElement(tag, ''); },
    createDocumentFragment: function createFragMock() { return createDeepMockElement('div', 'cr-fragment'); },
    querySelector: function qDocMock() { return null; },
    querySelectorAll: function qDocAllMock() { return []; }
  };
  globalThis.window = {
    VSCODE_API: { postMessage: function mockPost() {} },
    document: globalThis.document
  };
  globalThis.CSS = { escape: function cssEsc(v) { return String(v); } };
  globalThis.requestAnimationFrame = function rafMock(fn) { fn(); return 1; };

  try {
    var hl = await import('../../src/UI/manager/chats/chatHistoryLoader.js');
    var drh = await import('../../src/UI/manager/diffs/diffResultHandler.js');
    var reloadCtx = { convId: 'conv_media_106', S: { toolCards: {}, _terminalCards: {}, _terminalCardOrder: [], _toolQueue: [], _toolIdCounter: 0 } };
    var reloadMsgs = [
      { role: 'user', content: 'apply edits, test perms, and screenshot' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'tc_patch_1', type: 'function', function: { name: 'patch_file', arguments: JSON.stringify({ file_path: samplePath }) } },
          { id: 'tc_perm_denied', type: 'function', function: { name: 'run_terminal', arguments: JSON.stringify({ command: 'rm -rf temp' }) } },
          { id: 'tc_shot_1', type: 'function', function: { name: 'screenshotPage', arguments: '{}' } }
        ]
      },
      {
        role: 'tool',
        tool_call_id: 'tc_patch_1',
        tool_name: 'patch_file',
        content: 'File patched',
        result: {
          success: true,
          file_path: samplePath,
          checkpoint_id: 'cp_reload_106',
          permissionRecord: { id: 'tc_patch_1', tool: 'patch_file', decision: 'always-allow', always: true },
          diffSnapshot: snapshots.patch_file
        }
      },
      {
        role: 'tool',
        tool_call_id: 'tc_perm_denied',
        tool_name: 'run_terminal',
        content: 'Permission denied by user.',
        result: {
          success: false,
          message: 'Permission denied by user.',
          permissionRecord: { id: 'tc_perm_denied', tool: 'run_terminal', decision: 'deny', always: false }
        }
      },
      reloadedShotTool
    ];

    hl.loadHistory(reloadCtx, mockMsgList, reloadMsgs);

    openHistoryGroups(mockMsgList, true);
    var diffCards = mockMsgList.querySelectorAll('.cr-diff-card');
    var undoBars = mockMsgList.querySelectorAll('.cr-tool-undo-bar');
    var permSections = mockMsgList.querySelectorAll('.cr-permission-section');
    var toolCards = mockMsgList.querySelectorAll('.cr-tool-card');
    assert.strictEqual(diffCards.length, 1, 'loadHistory restores diff card for patch_file');
    assert.strictEqual(undoBars.length, 1, 'loadHistory restores checkpoint undo bar below diff card');
    assert.strictEqual(permSections.length, 2, 'loadHistory restores permission decision badges for both tool and terminal cards');
    assert.ok(toolCards[0].open && toolCards[1].open, 'Diff and terminal details load after expanding');
    assert.strictEqual(toolCards[2].dataset.toolName, 'screenshotPage', 'Third card is screenshotPage');
    assert.strictEqual(toolCards[2].open, true, 'Screenshot opens on demand');
    assert.strictEqual(toolCards[2].dataset.hasVisualMedia, '1', 'Screenshot tool card marks visual media preserved');

    // Verify diffResultHandler handles dataset.diffId selector fallback when #id is unavailable
    var fakeDocCard = createDeepMockElement('div', 'cr-diff-card');
    fakeDocCard.dataset.diffId = 'diff_sel_106';
    var fakeActions = createDeepMockElement('div', 'cr-diff-actions');
    fakeDocCard.appendChild(fakeActions);
    globalThis.document.getElementById = function getElMock() { return null; };
    globalThis.document.querySelector = function qSelMock(sel) {
      return sel.indexOf('diff_sel_106') !== -1 ? fakeDocCard : null;
    };
    drh.handleDiffResult({ diffId: 'diff_sel_106', result: { success: true } });
    assert.ok(fakeActions.innerHTML.indexOf('Changes Applied') !== -1, 'diffResultHandler updates card via [data-diff-id] fallback');
    drh.handleDiffResult({ diffId: 'diff_sel_106', result: { success: true, status: 'rejected' } });
    assert.match(fakeActions.innerHTML, /Rejected/);
    drh.handleDiffResult({ diffId: 'diff_sel_106', result: { success: true, status: 'approved', partial: true } });
    assert.match(fakeActions.innerHTML, /Selected changes approved/);
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
    globalThis.CSS = origCss;
    globalThis.requestAnimationFrame = origRaf;
    dm.clearSessionPatches('sess_sub_106');
  }
  console.log('✓ Vector 106 Passed: GlobalStorage v2 migration, diff/permission capture, media URI rewriting & reload UI parity verified.');
}

// Verify find_in_files sandbox/unindexed search, browser context & selectOption, subagent aliases, MCP memory isolation & summary grounding
async function verifyToolAndAgentRemediation(ctx) {
  console.log('--- TEST 107: Sandbox Search, Browser Context/Tools, Subagent Aliases, MCP Memory Scope & Verified Report ---');
  ensureToolsRegistered();

  // 1. Verify find_in_files searches ~/.coderun/sandbox and fresh workspace files
  var sandboxDir = fs.mkdtempSync(path.join(ctx.testDir, 'sandbox-107-'));
  var sandboxProbeFile = path.join(sandboxDir, 'probe_search_107.js');
  ps.setCustomSandboxRoot(sandboxDir);
  try {
    fs.writeFileSync(sandboxProbeFile, 'var uniqueToken107 = "SANDBOX_GREP_OK_107";\n', 'utf8');
    var sbSearchGen = findInFilesTool({ query: 'SANDBOX_GREP_OK_107', folder_path: '~/.coderun/sandbox' }, { workspace: ctx.testDir });
    var sbStep = await sbSearchGen.next();
    var sbResult = null;
    while (!sbStep.done) {
      if (sbStep.value && sbStep.value.type === 'tool_result') sbResult = sbStep.value;
      sbStep = await sbSearchGen.next();
    }
    assert.ok(sbResult && sbResult.success && sbResult.results.length >= 1, 'find_in_files finds matches inside ~/.coderun/sandbox');

    // Fresh unindexed workspace file search
    var freshWs = path.join(ctx.testDir, 'fresh_grep_ws_107');
    fs.mkdirSync(freshWs, { recursive: true });
    fs.writeFileSync(path.join(freshWs, 'brand_new_107.js'), 'var marker107 = "UNINDEXED_GREP_107";\n', 'utf8');
    var wsMatches = await sm.searchContent('UNINDEXED_GREP_107', freshWs);
    assert.strictEqual(wsMatches.length, 1, 'searchContent finds unindexed newly written workspace files');
  } finally {
    ps.setCustomSandboxRoot(null);
    if (fs.existsSync(sandboxProbeFile)) fs.unlinkSync(sandboxProbeFile);
  }

  // 2. Verify tool descriptors & browser tools schema improvements
  var findDef = tr.get('find_in_files');
  assert.ok(findDef && findDef.parameters && findDef.parameters.folder_path, 'find_in_files exposes folder_path parameter');
  assert.ok(findDef.description.indexOf('~/.coderun/sandbox') !== -1, 'find_in_files states sandbox support');
  var selectDef = tr.get('selectOption');
  assert.ok(selectDef && selectDef.parameters && selectDef.parameters.value, 'selectOption integrated browser tool is registered');

  // 3. Verify browserContextProvider injects active integrated browser tab info
  var origPageId = bs.getActivePageId();
  var origUrl = bs.getCurrentUrl();
  bs.setActivePageId('page_ctx_107');
  bs.getBrowserState().currentUrl = 'http://localhost:8000/form.html';
  var browserSummary = bcp.getBrowserContextSummary();
  assert.ok(browserSummary.indexOf('page_ctx_107') !== -1 && browserSummary.indexOf('http://localhost:8000/form.html') !== -1, 'browserContextProvider reports active integrated browser state');
  bs.setActivePageId(origPageId);
  bs.getBrowserState().currentUrl = origUrl;

  // 4. Verify spawn_subagent schema + legacy sync alias acceptance
  var spawnDef = tr.get('spawn_subagent');
  assert.deepStrictEqual(spawnDef.parameters.execution.enum, ['background', 'async', 'parallel', 'wait', 'sync'], 'spawn_subagent accepts the documented legacy sync alias');

  var launch = { id: 'worker', name: 'Worker', task: 'Review' };
  for (var mode of spawnDef.parameters.execution.enum) {
    assert.strictEqual(tr.validate('spawn_subagent', { ...launch, execution: mode }).valid, true);
  }
  assert.strictEqual(tr.validate('spawn_subagent', { ...launch, execution: 'invalid' }).valid, false);

  // 5. Verify MCP memory isolation and reset repo
  var memCfg = { id: 'memory', env: {} };
  mms.applyMemoryServerIsolationEnv(memCfg, 'memory', ctx.testDir);
  assert.ok(memCfg.env.MEMORY_FILE_PATH && memCfg.env.MEMORY_FILE_PATH.indexOf('mcp-memory') !== -1, 'mcpMemoryScopeService scopes MEMORY_FILE_PATH per workspace');
  var resetOutcome = await mmr.resetMemoryStorageFile(memCfg.env.MEMORY_FILE_PATH);
  assert.strictEqual(resetOutcome.success, true, 'resetMemoryStorageFile resets scoped memory storage cleanly');
  if (fs.existsSync(memCfg.env.MEMORY_FILE_PATH)) fs.unlinkSync(memCfg.env.MEMORY_FILE_PATH);

  // 6. Verify summaryGroundingService + formatExecutionReport produce real report text
  var reportData = sgs.buildVerifiedExecutionReport('sess_report_107', { failedMutations: [] }, { durationMs: 42, steps: [{ toolCalls: [{ toolName: 'read_file', success: true, durationMs: 12 }] }] });
  var reportText = te.formatExecutionReport(reportData);
  assert.ok(reportText.indexOf('## EXECUTION REPORT') !== -1 && reportText.indexOf('read_file') !== -1, 'formatExecutionReport produces real trace report instead of No execution report');
  console.log('✓ Vector 107 Passed: Sandbox search, browser context/tools, subagent modes, MCP memory isolation & verified execution reports validated.');
}

// Verify full tool call/args/output persistence, actionLog restore, Permission decision heading, streaming input refresh & URI sanitization
async function verifyFullPersistenceAndScreenshotParity(ctx) {
  console.log('--- TEST 108: Full Tool Persistence Mirror, Streaming Input Fix, ActionLog Restore & Portable Media URIs ---');

  // 1. Verify uiHistoryMirrorService shields persisted tool outputs from pre-flight context trimming/eviction
  var longToolOutput = 'FULL_OUTPUT_' + new Array(5000).join('x');
  var runtimeMsgs = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Fetch github zen' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'tc_zen_108', type: 'function', function: { name: 'mcp__web-fetch__http_get', arguments: JSON.stringify({ url: 'https://api.github.com/zen' }) } }] },
    { role: 'tool', tool_call_id: 'tc_zen_108', tool_name: 'mcp__web-fetch__http_get', content: longToolOutput, result: { success: true, content: 'Status: 200\n\nKeep it logically awesome.' } }
  ];
  var mirrorCtx = { plan: null };
  var initialSynced = hs.extractCleanUiMessagesForSync(runtimeMsgs, mirrorCtx);
  var persistedBeforeTrim = uhm.syncImmutableUiHistory(mirrorCtx, initialSynced);
  assert.strictEqual(persistedBeforeTrim.length, 3, 'Mirror initializes with user, assistant(tool_calls), and tool message');

  // Simulate aggressive context trim + eviction on prompt messages
  cbg.autoTrimMessagesForContextLimit(runtimeMsgs, [], 500);
  mirrorCtx.contextEvicted = true;
  var syncedAfterTrim = hs.extractCleanUiMessagesForSync(runtimeMsgs, mirrorCtx);
  var persistedAfterTrim = uhm.syncImmutableUiHistory(mirrorCtx, syncedAfterTrim);
  var zenToolRec = null;
  for (var zi = 0; zi < persistedAfterTrim.length; zi++) {
    if (persistedAfterTrim[zi].role === 'tool' && persistedAfterTrim[zi].tool_call_id === 'tc_zen_108') {
      zenToolRec = persistedAfterTrim[zi];
      break;
    }
  }
  assert.ok(zenToolRec && zenToolRec.content === longToolOutput, 'Immutable UI mirror preserves full un-trimmed tool output after context eviction/trimming');

  // 2. Verify toolActionLogHelper collects unique action lines onto result
  var collector = tal.createToolActionCollector();
  collector.record({ type: 'action', action: 'mcp__web-fetch__http_get', message: 'Invoking MCP tool "http_get" on server "web-fetch"' });
  collector.record({ type: 'action', action: 'mcp__web-fetch__http_get', message: 'Invoking MCP tool "http_get" on server "web-fetch"' });
  var actionTargetRes = collector.attachTo({ success: true, content: 'Status: 200' });
  assert.strictEqual(actionTargetRes.actionLog.length, 1, 'toolActionLogHelper deduplicates repeated action lines');

  // 3. Verify mediaUriSanitizer strips transient webviewUri while keeping canonical filePath
  var rawConvs = [
    {
      id: 'conv_108',
      schemaVersion: 2,
      messages: [
        {
          role: 'tool',
          tool_call_id: 'tc_shot_108',
          tool_name: 'screenshotPage',
          content: 'Captured',
          result: {
            success: true,
            webviewUri: 'https://file+.vscode-resource.vscode-cdn.net/shot.png',
            media: {
              type: 'image',
              filePath: path.join(ctx.testDir, 'shot_108.png'),
              webviewUri: 'https://file+.vscode-resource.vscode-cdn.net/shot.png'
            }
          }
        }
      ]
    }
  ];
  var sanitizedConvs = mus.sanitizeConversationsForStorage(rawConvs);
  assert.strictEqual(sanitizedConvs[0].messages[0].result.webviewUri, undefined, 'mediaUriSanitizer removes transient result.webviewUri');
  assert.strictEqual(sanitizedConvs[0].messages[0].result.media.webviewUri, undefined, 'mediaUriSanitizer removes transient result.media.webviewUri');
  assert.ok(sanitizedConvs[0].messages[0].result.media.filePath.endsWith('shot_108.png'), 'mediaUriSanitizer retains portable canonical filePath');

  // 4. Verify live streaming partial Tool Input stub updates on full args + reload restores actionLog & "Permission decision"
  var origWin = globalThis.window;
  var origDoc = globalThis.document;
  var origCss = globalThis.CSS;
  var origRaf = globalThis.requestAnimationFrame;

  var msgList108 = createDeepMockElement('div', 'cr-msg-list');
  globalThis.document = {
    createElement: function createEl108(tag) { return createDeepMockElement(tag, ''); },
    createDocumentFragment: function createFrag108() { return createDeepMockElement('div', 'cr-fragment'); },
    querySelector: function qDoc108() { return null; },
    querySelectorAll: function qDocAll108() { return []; }
  };
  globalThis.window = {
    VSCODE_API: { postMessage: function post108() {} },
    document: globalThis.document
  };
  globalThis.CSS = { escape: function cssEsc108(v) { return String(v); } };
  globalThis.requestAnimationFrame = function raf108(fn) { fn(); return 1; };

  try {
    var tx = await import('../../src/UI/manager/tools/toolCardRenderer.js');
    var hl = await import('../../src/UI/manager/chats/chatHistoryLoader.js');

    // Simulate live card created from partial streaming string chunk "{\"url\": \""
    var liveBotBody = createDeepMockElement('div', 'cr-bot-body');
    var liveS = { toolCards: {}, _seenToolIds: {}, _terminalCards: {}, _terminalCardOrder: [], _toolQueue: [], _toolIdCounter: 0, iterationCount: 1, botBody: liveBotBody };
    var liveCtx = { convId: 'conv_108', msgList: msgList108, S: liveS };
    var stubCard = tx.reuseOrCreateToolCard(liveS, msgList108, 'mcp__web-fetch__http_get', '{"url": "', 'tc_zen_108', 0);
    // Simulate completed args arriving on updateToolCard
    tx.updateToolCard(liveCtx, stubCard, 'success', {
      args: { url: 'https://api.github.com/zen' },
      content: 'Status: 200\n\nKeep it logically awesome.'
    });
    var updatedArgsPre = stubCard.querySelector('.cr-tool-card-args-pre');
    var updatedArgsText = updatedArgsPre ? ((updatedArgsPre.children && updatedArgsPre.children[0] && updatedArgsPre.children[0].textContent) || updatedArgsPre.innerHTML || updatedArgsPre.textContent || '') : '';
    var updatedSub = stubCard.querySelector('.cr-tool-card-subtitle');
    assert.ok(updatedArgsText.indexOf('https://api.github.com/zen') !== -1, 'updateToolCard replaces partial JSON string input with parsed full args');
    assert.strictEqual(updatedSub.textContent, 'https://api.github.com/zen', 'updateToolCard populates MCP URL subtitle');

    // Verify reload renders identical Tool Input + Action Log + Tool Output + Permission decision ("✓ Allowed")
    var reloadMsgList108 = createDeepMockElement('div', 'cr-msg-list');
    var reloadCtx108 = { convId: 'conv_108', S: { toolCards: {}, _terminalCards: {}, _terminalCardOrder: [], _toolQueue: [], _toolIdCounter: 0 } };
    hl.loadHistory(reloadCtx108, reloadMsgList108, [
      { role: 'user', content: 'run http_get' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'tc_zen_108', type: 'function', function: { name: 'mcp__web-fetch__http_get', arguments: JSON.stringify({ url: 'https://api.github.com/zen' }) } }]
      },
      {
        role: 'tool',
        tool_call_id: 'tc_zen_108',
        tool_name: 'mcp__web-fetch__http_get',
        content: 'Status: 200\n\nKeep it logically awesome.',
        result: {
          success: true,
          args: { url: 'https://api.github.com/zen' },
          content: 'Status: 200\n\nKeep it logically awesome.',
          actionLog: actionTargetRes.actionLog,
          permissionRecord: {
            id: 'tc_zen_108',
            tool: 'mcp__web-fetch__http_get',
            target: 'https://api.github.com/zen',
            decision: 'allow',
            always: false
          }
        }
      }
    ]);

    openHistoryGroups(reloadMsgList108, true);
    var reloadedActionLines = reloadMsgList108.querySelectorAll('.cr-tool-card-action-line');
    var reloadedPermSection = reloadMsgList108.querySelector('.cr-permission-section');
    assert.strictEqual(reloadedActionLines.length, 1, 'loadHistory restores actionLog line');
    assert.ok(reloadedPermSection && reloadedPermSection.innerHTML.indexOf('Permission decision') !== -1, 'Reload labels a settled permission as a decision');
    assert.doesNotMatch(reloadedPermSection.innerHTML, /Permission Required/, 'Approved history must not look like a pending request');
    assert.ok(reloadedPermSection && reloadedPermSection.innerHTML.indexOf('cr-permission-actions') !== -1, 'Reload renders permission actions container');
    assert.ok(reloadedPermSection && reloadedPermSection.innerHTML.indexOf('✓ Allowed') !== -1, 'Reload restores ✓ Allowed badge');
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
    globalThis.CSS = origCss;
    globalThis.requestAnimationFrame = origRaf;
  }

  console.log('✓ Vector 108 Passed: Full tool persistence mirror, streaming input sync, actionLog restore, Permission decision UI & portable screenshot URIs verified.');
}

// Verify background terminal stop/exit, subagent launch completion, and cold-reload orphan reconciliation
async function verifyTerminalSubagentAndReloadStatusSettlement() {
  console.log('--- TEST 109: Terminal Exit/Stop Persistence, Subagent Launch Settlement & Cold-Reload Orphan Reconciliation ---');

  // 1. Verify stopTerminal emits terminal_exit even when background task is cancelled, and terminalHistoryUpdater settles uiMirror
  var exitEvents = [];
  var termSessId = 'sess_term_109';
  var termSess = tss.getSession(termSessId);
  tss.setSendEventCallback(function captureTermEv(ev) {
    exitEvents.push(ev);
  }, termSessId);
  var histCtx109 = {
    immutableUiMessages: [
      { role: 'user', content: 'start bg server' },
      {
        role: 'tool',
        tool_call_id: 'tc_bg_109',
        tool_name: 'run_terminal',
        content: 'Background server started',
        result: { status: 'running', background: true, task_id: 'term_bg_109', success: true }
      }
    ]
  };
  termSess.onTerminalExitCallback = function onTestExit(upd) {
    thu.reconcileTerminalMessageStatus(histCtx109, upd);
  };
  termSess.backgroundTasks.term_bg_109 = { id: 'term_bg_109', command: 'python -m http.server', status: 'running', childProcess: null };
  termSess.activeBackgroundExecId = 'term_bg_109';
  termSess.lastBackgroundActive = true;

  await tcCtrl.stopTerminal(termSessId, 'background');
  var hasTerminalExit = exitEvents.some(function isTermExit(e) { return e && e.type === 'terminal_exit' && e.taskId === 'term_bg_109' && e.stopped === true; });
  assert.strictEqual(hasTerminalExit, true, 'stopTerminal emits terminal_exit with stopped:true for background task');
  assert.strictEqual(histCtx109.immutableUiMessages[1].result.status, 'stopped', 'terminalHistoryUpdater settles run_terminal status to stopped');
  tss.removeSession(termSessId);

  // 2. Verify spawn_subagent launch message is settled automatically when subagent_response arrives in mirror
  var mirrorCtx109 = { immutableUiMessages: [] };
  var syncedSubMsgs = [];
  hs.forwardHistoryUpdate([
    { role: 'user', content: 'run subagent' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'tc_spawn_109', type: 'function', function: { name: 'spawn_subagent', arguments: JSON.stringify({ id: 'fs-explorer', execution: 'background' }) } }]
    },
    {
      role: 'tool',
      tool_call_id: 'tc_spawn_109',
      tool_name: 'spawn_subagent',
      content: 'running',
      result: { status: 'running', agentId: 'fs-explorer', subagent_id: 'fs-explorer', success: true }
    },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'tc_sr_109', type: 'function', function: { name: 'subagent_response', arguments: JSON.stringify({ id: 'fs-explorer' }) } }]
    },
    {
      role: 'tool',
      tool_call_id: 'tc_sr_109',
      tool_name: 'subagent_response',
      content: 'Subagent finished report',
      result: { agentId: 'fs-explorer', subagent_id: 'fs-explorer', status: 'completed', output: 'Done' }
    }
  ], 0, function captureSyncEv109(ev) {
    if (ev && Array.isArray(ev.messages)) syncedSubMsgs = ev.messages;
  }, mirrorCtx109, {});
  assert.strictEqual(syncedSubMsgs[2].result.status, 'completed', 'uiHistoryMirror settles spawn_subagent launch message when subagent_response arrives');
  assert.strictEqual(mirrorCtx109.immutableUiMessages[2].result.status, 'completed', 'immutableUiMessages persists settled spawn_subagent status');

  // Direct check of markSubagentLaunchMessageSettled for failed subagents
  var subFailMsgs = [
    { role: 'tool', tool_name: 'resume_subagent', tool_call_id: 'tc_res_1', result: { subagent_id: 'sub_fail_1', status: 'running', success: true } }
  ];
  shu.markSubagentLaunchMessageSettled(subFailMsgs, 'sub_fail_1', { status: 'failed', success: false });
  assert.strictEqual(subFailMsgs[0].result.status, 'failed', 'markSubagentLaunchMessageSettled transitions resume_subagent to failed');

  // 3. Verify conversationStatusReconciler settles dead reload orphans while preserving plan/inspect tools & healing bad interrupted plan records
  var coldConvs = JSON.parse(csr.reconcileOrphanedToolStatuses(JSON.stringify([
    {
      id: 'conv_cold_109',
      messages: [
        { role: 'user', content: 'run tasks' },
        { role: 'tool', tool_name: 'run_terminal', tool_call_id: 'tc_t1', result: { status: 'running', background: true, task_id: 'bg_dead', success: true } },
        { role: 'tool', tool_name: 'spawn_subagent', tool_call_id: 'tc_s1', result: { status: 'running', subagent_id: 'sub_dead', success: true } },
        { role: 'tool', tool_name: 'read_file', tool_call_id: 'tc_p1', content: 'Pending execution...', result: { status: 'pending', message: 'Pending execution...' } },
        { role: 'tool', tool_name: 'create_plan', tool_call_id: 'tc_cp1', result: { status: 'active', success: true, plan: { status: 'active' } } },
        { role: 'tool', tool_name: 'update_plan', tool_call_id: 'tc_up1', result: { status: 'interrupted', success: false, plan: { status: 'active' } } },
        { role: 'tool', tool_name: 'check_terminal_state', tool_call_id: 'tc_cts1', result: { status: 'running', success: true } }
      ]
    },
    {
      id: 'conv_live_109',
      messages: [
        { role: 'tool', tool_name: 'run_terminal', tool_call_id: 'tc_t_live', result: { status: 'running', background: true, task_id: 'bg_alive', success: true } }
      ]
    }
  ]), {
    isConversationActive: function isActMock(cid) { return cid === 'conv_live_109'; },
    isSubagentLive: function isSubLiveMock() { return false; },
    isTerminalTaskLive: function isTermLiveMock(cid, tid) { return cid === 'conv_live_109' && tid === 'bg_alive'; }
  }));

  assert.strictEqual(coldConvs[0].messages[1].result.status, 'stopped', 'Cold reload settles orphaned background terminal to stopped');
  assert.strictEqual(coldConvs[0].messages[2].result.status, 'completed', 'Cold reload settles orphaned spawn_subagent launch to completed');
  assert.strictEqual(coldConvs[0].messages[3].result.status, 'interrupted', 'Cold reload settles aborted pending placeholder to interrupted');
  assert.strictEqual(coldConvs[0].messages[4].result.status, 'active', 'create_plan preserves active plan status without becoming interrupted');
  assert.strictEqual(coldConvs[0].messages[4].result.success, true, 'create_plan preserves success:true');
  assert.strictEqual(coldConvs[0].messages[5].result.status, 'active', 'Previously misclassified update_plan heals back to active plan status');
  assert.strictEqual(coldConvs[0].messages[5].result.success, true, 'Healed update_plan restores success:true');
  assert.strictEqual(coldConvs[0].messages[6].result.status, 'running', 'check_terminal_state preserves inspected terminal status');
  assert.strictEqual(coldConvs[1].messages[0].result.status, 'running', 'Live active background task retains running status');

  // 4. Verify chatHistoryLoader renders Stopped/Completed/Interrupted cards cleanly and keeps all dropdowns closed
  var origWin = globalThis.window;
  var origDoc = globalThis.document;
  var origCss = globalThis.CSS;
  var origRaf = globalThis.requestAnimationFrame;
  var reloadMsgList109 = createDeepMockElement('div', 'cr-msg-list');
  globalThis.document = {
    createElement: function createEl109(tag) { return createDeepMockElement(tag, ''); },
    createDocumentFragment: function createFrag109() { return createDeepMockElement('div', 'cr-fragment'); },
    querySelector: function qSel109() { return null; },
    querySelectorAll: function qSelAll109() { return []; }
  };
  globalThis.window = {
    VSCODE_API: { postMessage: function postMock109() {} },
    document: globalThis.document
  };
  globalThis.CSS = { escape: function cssEsc109(v) { return String(v); } };
  globalThis.requestAnimationFrame = function raf109(fn) { fn(); return 1; };

  try {
    var hl = await import('../../src/UI/manager/chats/chatHistoryLoader.js');
    var reloadCtx109 = { convId: 'conv_109', S: { toolCards: {}, _terminalCards: {}, _terminalCardOrder: [], _toolQueue: [], _toolIdCounter: 0 } };
    hl.loadHistory(reloadCtx109, reloadMsgList109, [
      { role: 'user', content: 'reload check' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'tc_rel_term', type: 'function', function: { name: 'run_terminal', arguments: JSON.stringify({ command: 'python -m http.server 8123', background: true }) } },
          { id: 'tc_rel_sub', type: 'function', function: { name: 'spawn_subagent', arguments: JSON.stringify({ id: 'fs-explorer', execution: 'background' }) } },
          { id: 'tc_rel_int', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ file_path: 'a.js' }) } },
          { id: 'tc_rel_cp', type: 'function', function: { name: 'create_plan', arguments: JSON.stringify({ plan: '- [ ] 1 Step' }) } },
          { id: 'tc_rel_up', type: 'function', function: { name: 'update_plan', arguments: JSON.stringify({ plan: '- [x] 1 Step' }) } }
        ]
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rel_term',
        tool_name: 'run_terminal',
        content: 'Background command started',
        result: { status: 'running', background: true, success: true }
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rel_sub',
        tool_name: 'spawn_subagent',
        content: 'Subagent running',
        result: { status: 'running', agentId: 'fs-explorer', success: true }
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rel_int',
        tool_name: 'read_file',
        content: 'Pending execution...',
        result: { status: 'pending', message: 'Pending execution...' }
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rel_cp',
        tool_name: 'create_plan',
        content: '- [ ] 1 Step',
        result: { status: 'active', success: true, plan: { status: 'active' } }
      },
      {
        role: 'tool',
        tool_call_id: 'tc_rel_up',
        tool_name: 'update_plan',
        content: '- [x] 1 Step',
        result: { status: 'interrupted', success: false, plan: { status: 'completed' } }
      }
    ]);

    openHistoryGroups(reloadMsgList109, false);
    var reloadedCards109 = reloadMsgList109.querySelectorAll('.cr-tool-card');
    assert.strictEqual(reloadedCards109.length, 5, 'All five historical cards render');
    assert.strictEqual(reloadedCards109[0].dataset.status, 'stopped', 'Unreconciled stale background run_terminal renders as stopped on inactive reload');
    assert.strictEqual(reloadedCards109[0].open, false, 'Stopped terminal card stays collapsed on reload');
    assert.strictEqual(reloadedCards109[1].dataset.status, 'completed', 'Stale spawn_subagent renders as completed on reload');
    assert.strictEqual(reloadedCards109[1].open, false, 'Completed spawn_subagent card stays collapsed on reload');
    assert.strictEqual(reloadedCards109[2].dataset.status, 'interrupted', 'Stale pending placeholder renders as interrupted on reload');
    assert.strictEqual(reloadedCards109[2].open, false, 'Interrupted placeholder card stays collapsed on reload');
    assert.strictEqual(reloadedCards109[3].dataset.status, 'completed', 'create_plan active plan renders as completed on reload');
    assert.strictEqual(reloadedCards109[3].open, false, 'create_plan card stays collapsed on reload');
    assert.strictEqual(reloadedCards109[4].dataset.status, 'completed', 'Healed update_plan renders as completed on reload');
    assert.strictEqual(reloadedCards109[4].open, false, 'update_plan card stays collapsed on reload');
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
    globalThis.CSS = origCss;
    globalThis.requestAnimationFrame = origRaf;
  }

  console.log('✓ Vector 109 Passed: Terminal exit/stop persistence, subagent launch settlement & cold-reload orphan reconciliation verified.');
}

// Verify MCP/browser concurrency classification, symbolParser arrow/CRLF fixes, LSP/subagent formatting, side effects & visual observation
async function verifyConcurrencySymbolsCoverageSideEffectsAndVision(ctx) {
  console.log('--- TEST 110: UI Concurrency Serialization, SymbolParser, Formatters, Tool Coverage, Side Effects & Visual Screenshot Loop ---');
  ensureToolsRegistered();

  // 1. Verify MCP UI & mutation tools classify as serialized while pure reads stay parallel-safe
  assert.strictEqual(tcc.classifyMcpToolConcurrency('puppeteer_type', 'Type into element').concurrency, 'serialized', 'MCP puppeteer_type is serialized');
  assert.strictEqual(tcc.classifyMcpToolConcurrency('puppeteer_click', 'Click button').concurrency, 'serialized', 'MCP puppeteer_click is serialized');
  assert.strictEqual(tcc.classifyMcpToolConcurrency('create_entities', 'Create entities').concurrency, 'serialized', 'MCP create_entities is serialized');
  assert.strictEqual(tcc.classifyMcpToolConcurrency('read_graph', 'Read memory graph').concurrency, 'parallel-safe', 'MCP read_graph stays parallel-safe');
  assert.strictEqual(tr.isReadOnly('typeInPage'), false, 'typeInPage is non-readOnly (serialized)');
  assert.strictEqual(tr.getExecutionSemantics('typeInPage').concurrency, 'serialized', 'typeInPage executes sequentially');

  // 2. Verify symbolParser extracts exported/unparenthesized arrows, function expressions, CommonJS exports & CRLF files
  var sampleSymCode = [
    'export function lowercase(s) { return String(s).toLowerCase(); }',
    'export const square = x => x * x;',
    'export const cube = (x) => x * x * x;',
    'const helperExpr = function(v) { return v; };',
    'exports.legacyFn = function(a) { return a; };'
  ].join('\r\n');
  var parsedSyms = sp.parseSymbols(sampleSymCode, 'helpers.js');
  var symNames = parsedSyms.map(function pickSymName(s) { return s.name; });
  assert.deepStrictEqual(symNames, ['lowercase', 'square', 'cube', 'helperExpr', 'legacyFn'], 'symbolParser extracts all JS function variants cleanly');

  // 3. Verify toolRegistry.formatResult serializes document_symbols, get_definition, find_references & subagents_list
  var fmtDocSym = tr.formatResult('document_symbols', { success: true, symbols: [{ name: 'square', kind: 'Function', line: 2 }] });
  var fmtDef = tr.formatResult('get_definition', { success: true, definitions: [{ file_path: 'helpers.js', line: 2 }] });
  var fmtRefs = tr.formatResult('find_references', { success: true, references: [{ file_path: 'app.js', line: 10 }] });
  var fmtSubs = tr.formatResult('subagents_list', { success: true, count: 1, subagents: [{ id: 'fs-explorer', status: 'running' }] });
  assert.ok(fmtDocSym.indexOf('square') !== -1, 'formatResult includes document_symbols entries');
  assert.ok(fmtDef.indexOf('helpers.js') !== -1, 'formatResult includes get_definition entries');
  assert.ok(fmtRefs.indexOf('app.js') !== -1, 'formatResult includes find_references entries');
  assert.ok(fmtSubs.indexOf('fs-explorer') !== -1 && fmtSubs.indexOf('Count: 1') !== -1, 'formatResult includes subagents_list count and items');

  // 4. Verify toolUsageAudit X-of-Y coverage & sideEffectLedger persisted MCP tracking
  var auditCtx110 = {};
  tua.recordToolInvocation(auditCtx110, 'read_file', true);
  tua.recordToolInvocation(auditCtx110, 'list_symbols', true);
  var covReport = tua.buildToolCoverageReport(auditCtx110, [{ name: 'read_file' }, { name: 'list_symbols' }, { name: 'write_file' }, { name: 'delete_file' }]);
  assert.strictEqual(covReport.invokedCount, 2, 'Invoked count tracks distinct executed tools');
  assert.strictEqual(covReport.availableCount, 4, 'Available count tracks exposed tool count');

  sel.recordSideEffectMutation(auditCtx110, 'mcp__memory__create_entities', { entities: [{ name: 'DemoWorkspace' }, { name: 'Inception' }] }, { success: true });
  sel.recordSideEffectMutation(auditCtx110, 'mcp__memory__delete_entities', { entityNames: ['Inception'] }, { success: true });
  var persistedEffects = sel.summarizePersistedSideEffects(auditCtx110);
  assert.deepStrictEqual(persistedEffects.persistedMcpEntities, ['DemoWorkspace'], 'Side-effect ledger tracks created vs deleted MCP memory entities');

  // 5. Verify visualObservationHelper encodes captured screenshot PNG into vision observation payload
  var pngPath110 = path.join(ctx.testDir, 'shot_110.png');
  fs.writeFileSync(pngPath110, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  var obsMsg = await voh.buildScreenshotObservationMessage([
    { tool_name: 'screenshotPage', result: { success: true, media: { type: 'image', filePath: pngPath110, filename: 'shot_110.png' } } }
  ]);
  assert.ok(obsMsg && obsMsg.source === 'tool_visual_observation' && obsMsg.isSystemFeedback === true, 'Screenshot produces transient visual observation message');
  assert.ok(Array.isArray(obsMsg.images) && obsMsg.images.length === 1 && obsMsg.images[0].indexOf('data:image/png;base64,') === 0, 'Screenshot image encoded as data URI for vision models');

  console.log('✓ Vector 110 Passed: Concurrency serialization, symbolParser, result formatters, X-of-Y audit, side-effect ledger & screenshot vision inspection verified.');
}

// Verify selectOption return/await + DOM verification, media side-effect tracking & live execution ledger injection
async function verifySelectOptionAndLiveLedger(ctx) {
  console.log('--- TEST 111: selectOption Verified Selection & Ref Handling, Media Tracking & Live Execution Ledger ---');

  var origLmTools = vscodeMock111.lm.tools;
  var origInvokeLm = vscodeMock111.lm.invokeTool;
  var origBrowserState = Object.assign({}, bState.getBrowserState());
  var recordedScripts = [];

  vscodeMock111.lm.tools = [{ name: 'run_playwright_code' }];
  bState.getBrowserState().activePageId = 'page_111';
  bState.getBrowserState().currentUrl = 'http://127.0.0.1:8123/form.html';

  try {
    // 1. Successful verified selectOption returns selectedValue & starts script with return await
    vscodeMock111.lm.invokeTool = async function invokeOk111(name, opts) {
      recordedScripts.push(opts && opts.input && opts.input.code ? opts.input.code : '');
      return { content: [{ text: JSON.stringify({ ok: true, value: 'groq', label: 'Groq' }) }] };
    };
    var selOkRes = await bis.selectDropdownOption('#provider', { label: 'Groq', pageId: 'page_111' }, 'page_111');
    assert.strictEqual(selOkRes.selectedValue, 'groq', 'selectDropdownOption returns verified value');
    assert.ok(selOkRes.message.indexOf('value="groq"') !== -1, 'selectDropdownOption message cites verified selected value');
    assert.ok(recordedScripts[0].indexOf('return await (async function selectOptionOnPage()') === 0, 'selectOption script uses return await so Playwright awaits selection');

    // 2. Aria ref passes aria-ref=e12 instead of invalid DOM [aria-ref]
    await bis.selectDropdownOption('', { ref: 'e12', value: 'groq', pageId: 'page_111' }, 'page_111');
    assert.ok(recordedScripts[1].indexOf('"aria-ref=e12"') !== -1, 'selectDropdownOption normalizes ref into Playwright aria-ref selector');
    assert.strictEqual(recordedScripts[1].indexOf('[aria-ref='), -1, 'Does not mangle ref into invalid CSS attribute selector');

    // 3. Unchanged/undefined evaluation MUST throw rather than returning fake success
    vscodeMock111.lm.invokeTool = async function invokeEmpty111() {
      return { content: [{ text: 'undefined' }] };
    };
    var threwOnUndefined = false;
    try {
      await bis.selectDropdownOption('#provider', { label: 'Groq', pageId: 'page_111' }, 'page_111');
    } catch (selErr1) {
      threwOnUndefined = selErr1 && selErr1.message.indexOf('did not verify change') !== -1;
    }
    assert.strictEqual(threwOnUndefined, true, 'selectDropdownOption rejects instead of faking success when Playwright returns undefined');

    vscodeMock111.lm.invokeTool = async function invokeMismatch111() {
      return { content: [{ text: JSON.stringify({ ok: false, error: 'No matching option in <select>' }) }] };
    };
    var threwOnNoMatch = false;
    try {
      await bis.selectDropdownOption('#provider', { label: 'Missing', pageId: 'page_111' }, 'page_111');
    } catch (selErr2) {
      threwOnNoMatch = selErr2 && selErr2.message.indexOf('No matching option') !== -1;
    }
    assert.strictEqual(threwOnNoMatch, true, 'selectDropdownOption surfaces explicit option-match failure');
  } finally {
    vscodeMock111.lm.tools = origLmTools;
    vscodeMock111.lm.invokeTool = origInvokeLm;
    bState.getBrowserState().activePageId = origBrowserState.activePageId;
    bState.getBrowserState().currentUrl = origBrowserState.currentUrl;
  }

  // 4. Verify liveExecutionLedger + mediaFiles + refreshIterationContext injection
  var ledgerCtx = {};
  tua.recordToolInvocation(ledgerCtx, 'read_file', true);
  tua.recordToolInvocation(ledgerCtx, 'read_file', true);
  tua.recordToolInvocation(ledgerCtx, 'screenshotPage', true);
  sel.recordSideEffectMutation(ledgerCtx, 'write_file', { file_path: '.coderun-tmp/form.html' }, { success: true });
  sel.recordSideEffectMutation(ledgerCtx, 'screenshotPage', {}, { success: true, media: { type: 'image', filePath: 'media/shot_111.png' } });
  sel.recordSideEffectMutation(ledgerCtx, 'mcp__memory__create_entities', { entities: [{ name: 'DemoNode' }] }, { success: true });

  var ledgerText = lel.formatLiveExecutionLedger(ledgerCtx);
  assert.ok(ledgerText.indexOf('Total tool calls executed: 3 across 2 distinct tools.') !== -1, 'Live ledger computes exact server-side total and distinct counts');
  assert.ok(ledgerText.indexOf('read_file=2, screenshotPage=1') !== -1, 'Live ledger includes per-tool breakdown');
  assert.ok(ledgerText.indexOf('media/shot_111.png') !== -1, 'Live ledger discloses persisted screenshot media files');

  var sysMsgs = [{ role: 'system', content: 'Base system instructions' }];
  await ce.refreshIterationContext(sysMsgs, 'thinking', ledgerCtx, 'sess_ledger_111', ctx.testDir);
  assert.ok(sysMsgs[0].content.indexOf('## LIVE EXECUTION LEDGER (AUTHORITATIVE SERVER COUNTS)') !== -1, 'refreshIterationContext injects live ledger before final model response');
  assert.ok(sysMsgs[0].content.indexOf('DemoNode') !== -1, 'Injected ledger keeps persisted MCP entities visible to model');

  console.log('✓ Vector 111 Passed: selectOption return/await + DOM verification, media tracking & live execution ledger verified.');
}

// Verify Turn-2+ LLM history optimization never overwrites full UI/DB tool outputs or edit diffs
async function verifyMultiTurnUiToolOutputAndDiffPreservation(ctx) {
  console.log('--- TEST 113: Multi-Turn UI Tool Output & Edit Diff Persistence Protection ---');

  var fullListContent = 'Tool: list_directory\nSuccess: true\nEntries: [{"name":"src","type":"dir"},{"name":"package.json","type":"file"}]';
  var fullFindContent = 'Tool: find_in_files\nSuccess: true\nResults:\n- README.md (2 matches): c-ruuuuu demo';
  var fullEditContent = 'Tool: edit_file\nSuccess: true\nMessage: File edited: ~/.coderun/sandbox/demo-fs/greeter.js';
  var sampleDiffSnap = {
    diffId: 'diff_113',
    tool: 'edit_file',
    filePath: '~/.coderun/sandbox/demo-fs/greeter.js',
    isNewFile: false,
    additions: 3,
    deletions: 0,
    original_content: 'export function a() {}\n',
    new_content: 'export function a() {}\nexport function customGreet() {}\n',
    status: 'approved'
  };

  var turn1SavedHistory = [
    { role: 'user', content: 'Inspect and edit' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'tc_ld_113', type: 'function', function: { name: 'list_directory', arguments: JSON.stringify({ folder_path: '.' }) } },
        { id: 'tc_fif_113', type: 'function', function: { name: 'find_in_files', arguments: JSON.stringify({ query: 'c-ruuuuu' }) } },
        { id: 'tc_ef_113', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ file_path: '~/.coderun/sandbox/demo-fs/greeter.js', old_string: 'a', new_string: 'b' }) } }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'tc_ld_113',
      tool_name: 'list_directory',
      content: fullListContent,
      result: { success: true, entries: [{ name: 'src', type: 'dir' }, { name: 'package.json', type: 'file' }] }
    },
    {
      role: 'tool',
      tool_call_id: 'tc_fif_113',
      tool_name: 'find_in_files',
      content: fullFindContent,
      result: { success: true, results: [{ path: 'README.md', matches: 2, snippet: 'c-ruuuuu demo' }] }
    },
    {
      role: 'tool',
      tool_call_id: 'tc_ef_113',
      tool_name: 'edit_file',
      content: fullEditContent,
      result: {
        success: true,
        file_path: '~/.coderun/sandbox/demo-fs/greeter.js',
        message: 'File edited: ~/.coderun/sandbox/demo-fs/greeter.js',
        checkpoint_id: 'cp_113',
        diffSnapshot: sampleDiffSnap
      }
    },
    { role: 'assistant', content: 'Done inspecting and editing.' }
  ];

  // Simulate Turn 2 starting: buildMessages compacts LLM prompt copy & omits result fields
  var turn2LlmMessages = await buildMessages('Follow-up question', {
    workspace: ctx.wsRoot,
    history: turn1SavedHistory,
    toolResults: []
  });

  // Confirm LLM copy sends full actual tool outputs, tool_name/name, tool_calls (id+name+args), and actual assistant response content
  var llmAsstCallMsg = turn2LlmMessages.find(function isAsstTc(m) { return m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0; });
  var llmAsstFinalMsg = turn2LlmMessages.find(function isAsstFin(m) { return m.role === 'assistant' && m.content === 'Done inspecting and editing.'; });
  var llmListMsg = turn2LlmMessages.find(function isLd(m) { return m.role === 'tool' && m.tool_call_id === 'tc_ld_113'; });
  var llmFindMsg = turn2LlmMessages.find(function isFif(m) { return m.role === 'tool' && m.tool_call_id === 'tc_fif_113'; });
  assert.ok(llmAsstCallMsg && llmAsstCallMsg.tool_calls[0].id === 'tc_ld_113' && llmAsstCallMsg.tool_calls[0].function.name === 'list_directory' && llmAsstCallMsg.tool_calls[0].function.arguments.indexOf('.') !== -1, 'LLM prompt preserves assistant tool_calls id, name, and arguments');
  assert.ok(llmAsstFinalMsg && llmAsstFinalMsg.content === 'Done inspecting and editing.', 'LLM prompt preserves actual assistant response content');
  assert.strictEqual(llmListMsg.tool_name, 'list_directory', 'LLM prompt preserves tool_name on historical tool message');
  assert.strictEqual(llmListMsg.name, 'list_directory', 'LLM prompt preserves name on historical tool message');
  assert.strictEqual(llmListMsg.content, fullListContent, 'LLM prompt preserves full actual list_directory output');
  assert.strictEqual(llmFindMsg.content, fullFindContent, 'LLM prompt preserves full actual find_in_files output');
  assert.strictEqual(llmListMsg._isHistoricalCompactedStub, undefined, 'No compacted stub tag emitted');

  // Seed immutableUiMessages BEFORE forwardHistoryUpdate runs (matches runAgentLoop.js)
  var sessionCtx113 = {};
  uhm.seedImmutableUiHistory(sessionCtx113, turn1SavedHistory);
  var syncedUiMsgs = [];
  hs.forwardHistoryUpdate(turn2LlmMessages, 0, function captureEv113(ev) {
    if (ev && ev.type === 'chat_history_update') {
      syncedUiMsgs = ev.messages;
    }
  }, sessionCtx113, { model: 'mercury-3', provider: 'compatible:inception' });

  var uiLdMsg = syncedUiMsgs.find(function isUiLd(m) { return m.role === 'tool' && m.tool_call_id === 'tc_ld_113'; });
  var uiFifMsg = syncedUiMsgs.find(function isUiFif(m) { return m.role === 'tool' && m.tool_call_id === 'tc_fif_113'; });
  var uiEfMsg = syncedUiMsgs.find(function isUiEf(m) { return m.role === 'tool' && m.tool_call_id === 'tc_ef_113'; });

  assert.strictEqual(uiLdMsg.content, fullListContent, 'UI history preserves full list_directory output instead of stub');
  assert.ok(Array.isArray(uiLdMsg.result && uiLdMsg.result.entries) && uiLdMsg.result.entries.length === 2, 'UI history preserves list_directory entries');
  assert.strictEqual(uiFifMsg.content, fullFindContent, 'UI history preserves full find_in_files output instead of stub');
  assert.ok(uiEfMsg.result && uiEfMsg.result.diffSnapshot && uiEfMsg.result.diffSnapshot.diffId === 'diff_113', 'UI history preserves edit_file diffSnapshot');
  assert.strictEqual(uiEfMsg.result.checkpoint_id, 'cp_113', 'UI history preserves edit_file checkpoint_id');
  assert.strictEqual(uiLdMsg._isHistoricalCompactedStub, undefined, 'Internal stub tag is stripped from synced UI payload');

  // Verify UI-side store merge guard ALSO protects stored messages even if a stub reaches it
  var preservedUiRec = pth113.preserveExistingToolFields(
    { role: 'tool', tool_call_id: 'tc_ld_113', content: "✅ Listed directory '.' successfully" },
    turn1SavedHistory[2]
  );
  assert.strictEqual(preservedUiRec.content, fullListContent, 'UI store guard refuses to overwrite full output with stub text');
  assert.ok(preservedUiRec.result && preservedUiRec.result.entries.length === 2, 'UI store guard preserves result object');

  // Verify Extension Host VS Code globalState write protection & hydration
  var globalStoreMap113 = {};
  var mockExtCtx113 = {
    globalState: {
      get: function getGs113(k, defVal) {
        return Object.prototype.hasOwnProperty.call(globalStoreMap113, k) ? globalStoreMap113[k] : defVal;
      },
      update: async function updGs113(k, val) {
        globalStoreMap113[k] = val;
      }
    }
  };
  await convSvc113.saveConversations({
    conversations: JSON.stringify([{ id: 'conv_gs_113', messages: turn1SavedHistory }])
  }, mockExtCtx113);

  // Attempt to overwrite VS Code globalState with compacted stubs & result-stripped edit message
  var compactedSave = await convSvc113.saveConversations({
    conversations: JSON.stringify([{
      id: 'conv_gs_113',
      messages: [
        { role: 'user', content: 'Inspect and edit' },
        turn1SavedHistory[1],
        { role: 'tool', tool_call_id: 'tc_ld_113', content: "✅ Listed directory '.' successfully" },
        { role: 'tool', tool_call_id: 'tc_fif_113', content: "✅ Found matches for 'c-ruuuuu' successfully" },
        { role: 'tool', tool_call_id: 'tc_ef_113', content: fullEditContent }
      ]
    }])
  }, mockExtCtx113);

  assert.strictEqual(compactedSave.ok, true, 'A protected legacy snapshot must still save successfully');
  var savedAfterOverwrite = JSON.parse(globalStoreMap113.coderun_conversations);
  var savedMsgs113 = savedAfterOverwrite[0].messages;
  assert.strictEqual(savedMsgs113[2].content, fullListContent, 'VS Code globalState preserves full list_directory output against stub overwrite');
  assert.strictEqual(savedMsgs113[3].content, fullFindContent, 'VS Code globalState preserves full find_in_files output against stub overwrite');
  assert.ok(savedMsgs113[4].result && savedMsgs113[4].result.diffSnapshot && savedMsgs113[4].result.diffSnapshot.diffId === 'diff_113', 'VS Code globalState preserves edit_file diffSnapshot against overwrite');

  // Hydrate stripped Turn 2 history directly from VS Code globalState
  var hydratedHist113 = hh113.hydrateHistoryFromStorage(mockExtCtx113, 'conv_gs_113', [
    { role: 'user', content: 'Inspect and edit' },
    turn1SavedHistory[1],
    { role: 'tool', tool_call_id: 'tc_ef_113', content: fullEditContent }
  ]);
  assert.ok(hydratedHist113[2].result && hydratedHist113[2].result.diffSnapshot, 'hydrateHistoryFromStorage restores edit diffSnapshot from VS Code globalState');

  // Verify requestConversations returns the full untouched history (never sample/stub results)
  var loadedPayload113 = null;
  var mockWebview113 = {
    asWebviewUri: function asWvu113(u) { return 'vscode-webview://test' + (u.fsPath || ''); },
    postMessage: function onPost113(msg) { loadedPayload113 = msg; }
  };
  convSvc113.requestConversations(mockWebview113, mockExtCtx113);
  assert.ok(loadedPayload113 && loadedPayload113.type === 'loadConversations', 'requestConversations posts loadConversations');
  var loadedConvs113 = JSON.parse(loadedPayload113.conversations);
  assert.strictEqual(loadedConvs113[0].messages.length, turn1SavedHistory.length, 'requestConversations sends back every message in the conversation');
  assert.strictEqual(loadedConvs113[0].messages[2].content, fullListContent, 'requestConversations sends full list_directory output, not sample stub');
  assert.strictEqual(loadedConvs113[0].messages[3].content, fullFindContent, 'requestConversations sends full find_in_files output, not sample stub');
  assert.ok(loadedConvs113[0].messages[4].result && loadedConvs113[0].messages[4].result.diffSnapshot, 'requestConversations sends full edit_file diffSnapshot');

  console.log('✓ Vector 113 Passed: Multi-turn LLM compaction never overwrites stored UI tool outputs or edit diffs.');
}

// Vector 114: Stage 3 narration trimming & Stage 4/6 wire artifacts never overwrite or duplicate UI history
async function verifyCompactedNarrationAndFoldedHistoryPreservation() {
  console.log('Running Vector 114: Stage 3/4/6 Wire Compaction Never Overwrites Assistant Narration or Duplicates UI Turns...');
  var fullNarration = 'I have access to these tool categories:\n- Workspace files: list, search, read, create, edit, and delete files and folders.\n- Terminal: run commands, tests, builds, and Git operations in your workspace.\n' + 'Details '.repeat(90) + 'I work within the active workspace and the repository root.';
  var origHistory = [
    { role: 'user', seq: 1, content: 'Demonstrate all the tools you have access to' },
    {
      role: 'assistant',
      seq: 2,
      content: fullNarration,
      thinking: 'Checking available tool schemas before summarizing.',
      tool_calls: [{ id: 'tc_list_114', type: 'function', function: { name: 'list_directory', arguments: '{"folder_path":"."}' } }]
    },
    { role: 'tool', seq: 3, tool_call_id: 'tc_list_114', tool_name: 'list_directory', content: 'src/\ntest/\npackage.json' },
    { role: 'assistant', seq: 4, content: 'Final turn answer completed.' },
    { role: 'user', seq: 5, content: 'why not tools' }
  ];

  var sessionCtx114 = {
    contextCompacted: true,
    _wireIdToOrigId: { wtc_1: 'tc_list_114' }
  };
  uhm.seedImmutableUiHistory(sessionCtx114, origHistory);

  var compactedWireMsgs = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', _isCompactedFoldGroup: true, content: '[Earlier steps in this task (seq 1-1): list_directory. Full details recallable via recall_tool_result.]' },
    {
      role: 'assistant',
      seq: 2,
      content: 'I have access to these tool categories:\n[... 584 chars trimmed (narration) ...]\nI work within the active workspace and the',
      tool_calls: [{ id: 'wtc_1', type: 'function', function: { name: 'list_directory', arguments: '{"_omitted_chars":2048}' } }]
    },
    { role: 'tool', seq: 3, tool_call_id: 'wtc_1', tool_name: 'list_directory', content: '[emergency_capped] list_directory output (900 chars omitted; call recall_tool_result(seq=3) to view).' },
    { role: 'assistant', seq: 4, content: 'Final turn answer completed.' },
    { role: 'user', seq: 5, content: 'why not tools' }
  ];

  var emittedMsgs = [];
  hs.forwardHistoryUpdate(compactedWireMsgs, 0, function onUpdate114(ev) {
    if (ev && ev.type === 'chat_history_update') {
      emittedMsgs = ev.messages;
    }
  }, sessionCtx114, { model: 'gpt-6-luna', provider: 'openai' });

  assert.strictEqual(emittedMsgs.length, origHistory.length, 'Compacted wire update never duplicates or injects Stage 4 fold rows');
  assert.strictEqual(emittedMsgs[1].content, fullNarration, 'Full assistant narration is preserved over Stage 3 trimmed snippet');
  assert.strictEqual(emittedMsgs[1].tool_calls[0].id, 'tc_list_114', 'Canonical tool_call id stays intact');
  assert.strictEqual(emittedMsgs[1].tool_calls[0].function.arguments, '{"folder_path":"."}', 'Full tool_call arguments stay intact over Stage 6 _omitted_chars');
  assert.strictEqual(emittedMsgs[2].content, 'src/\ntest/\npackage.json', 'Full tool output stays intact over [emergency_capped] stub');
  assert.ok(!emittedMsgs.some(function hasFoldText(m) { return String(m.content || '').indexOf('[Earlier steps in this task') !== -1; }), 'No Stage 4 fold summary leaks into UI history');

  var preservedAsst = pth113.preserveExistingAssistantFields(
    {
      role: 'assistant',
      content: 'I have access...\n[... 584 chars trimmed (narration) ...]\nI work...',
      tool_calls: [{ id: 'tc_list_114', type: 'function', function: { name: 'list_directory', arguments: '{"_omitted_chars":2048}' } }]
    },
    origHistory[1]
  );
  assert.strictEqual(preservedAsst.content, fullNarration, 'UI conversationStore assistant guard blocks Stage 3 narration overwrite');
  assert.strictEqual(preservedAsst.tool_calls[0].function.arguments, '{"folder_path":"."}', 'UI conversationStore assistant guard blocks Stage 6 argument overwrite');
  console.log('✓ Vector 114 Passed: Stage 3/4/6 compaction artifacts never overwrite or duplicate UI history.');
}

// Execute reload parity and tool remediation tests
export async function runReloadParityAndFixesTests(ctx) {
  await verifyReloadParityAndPersistence(ctx);
  await verifyToolAndAgentRemediation(ctx);
  await verifyFullPersistenceAndScreenshotParity(ctx);
  await verifyTerminalSubagentAndReloadStatusSettlement();
  await verifyConcurrencySymbolsCoverageSideEffectsAndVision(ctx);
  await verifySelectOptionAndLiveLedger(ctx);
  await verifyMultiTurnUiToolOutputAndDiffPreservation(ctx);
  await verifyCompactedNarrationAndFoldedHistoryPreservation();
}
