// ==========================================
// PR C: ATOMIC STORAGE ADAPTER, SLIM DIFFS & UI PARITY TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as jcs from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as cbs from '../../src/extension/manager/chats/chatBootstrapService.js';
import * as drh from '../../src/extension/tools/shared/diffRequestHelper.js';
import * as mus from '../../src/UI/manager/media/mediaUriSanitizer.js';
import * as mur from '../../src/extension/manager/media/mediaUriRewriter.js';
import * as mm from '../../src/extension/media/mediaManager.js';
import * as udcr from '../../src/UI/manager/diffs/unifiedDiffCardRenderer.js';
import * as uiStore from '../../src/UI/manager/dashboard/conversationStore.js';
import * as uiDs from '../../src/UI/manager/dashboard/dashboardState.js';
import * as tcr from '../../src/UI/manager/tools/toolCardRenderer.js';
import { createVmMockElement } from '../helpers/testEnv.js';

// Build mock extension context backed by temp globalStorageUri and in-memory globalState
function createTempStorageContext(rootDir) {
  var gs = {};
  return {
    gs: gs,
    ctx: {
      globalStorageUri: { fsPath: rootDir },
      globalState: {
        get: function getGs(k, defVal) { return Object.prototype.hasOwnProperty.call(gs, k) ? gs[k] : defVal; },
        update: async function updGs(k, val) { gs[k] = val; }
      }
    }
  };
}

// Verify atomic offload, .meta.json reconciliation, stale .tmp sweep, and dirty-only flushing (S7, R9, T10, T11, T12)
async function verifyAtomicPerChatOffloadAndDirtyFlush() {
  var tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-prc-storage-'));
  try {
    var env = createTempStorageContext(tmpRoot);
    var chatsDir = path.join(tmpRoot, 'chats');
    fs.mkdirSync(chatsDir, { recursive: true });

    // Seed a stale .tmp crash file and an orphan .meta.json before startup sweep & reconciliation
    fs.writeFileSync(path.join(chatsDir, 'stale_crash.json.tmp'), '{"incomplete":true', 'utf8');
    fs.writeFileSync(path.join(chatsDir, 'orphan_meta.meta.json'), JSON.stringify({ id: 'orphan_meta', title: 'Ghost' }), 'utf8');

    var sweepRes = await csa.sweepStaleChatTempFiles(env.ctx.globalStorageUri);
    assert.strictEqual(sweepRes.deleted, 1, 'Startup sweeps stale .tmp files (T11)');

    var convA = {
      id: 'conv_a_prc',
      title: 'First Thread',
      schemaVersion: 3,
      updatedAt: 1000,
      messages: [
        { role: 'user', kind: 'user', seq: 1, content: 'Inspect logs' },
        { role: 'tool', kind: 'tool', seq: 2, tool_call_id: 'tc_a1', tool_name: 'read_file', content: 'FULL_OUTPUT_' + 'x'.repeat(900) }
      ]
    };
    var convB = {
      id: 'conv_b_prc',
      title: 'Second Thread',
      schemaVersion: 3,
      updatedAt: 2000,
      messages: [{ role: 'user', kind: 'user', seq: 1, content: 'Keep clean' }]
    };

    // Offload at low test threshold (600 bytes < payload size) and confirm offload order (S7)
    var saveOut = await csa.saveStoredConversationsUnified(env.ctx, [convA, convB], { thresholdBytes: 600 });
    assert.strictEqual(saveOut.mode, 'file_offloaded');
    assert.strictEqual(env.gs.coderun_conversations, '[]', 'Inline globalState payload cleared after offload verification (S7)');
    assert.strictEqual(env.gs.coderun_conversations_storage_index.mode, 'file_offloaded');
    var convAPaths = jcs.resolveJsonlPaths(chatsDir, 'conv_a_prc');
    assert.ok(fs.existsSync(convAPaths.jsonlPath), 'First threshold offload writes JSONL payload');
    assert.ok(fs.existsSync(convAPaths.idxPath) && fs.existsSync(convAPaths.headPath), 'First threshold offload writes JSONL index and header');
    assert.ok(fs.existsSync(path.join(chatsDir, 'conv_a_prc.meta.json')), '.meta.json written last (T10)');

    // Delete one .meta.json and confirm reconcileChatDirectoryMeta rebuilds missing meta & ignores orphan meta (T10)
    fs.unlinkSync(path.join(chatsDir, 'conv_b_prc.meta.json'));
    var recDir = await csa.reconcileChatDirectoryMeta(env.ctx.globalStorageUri);
    assert.strictEqual(recDir.rebuilt, 1, 'Rebuilt missing .meta.json from chat file (T10)');
    assert.strictEqual(recDir.orphanedMetas, 1, 'Ignored orphan .meta.json without a JSON or JSONL conversation file (T10)');
    assert.strictEqual(recDir.metas.length, 2);

    // Reload via unified loader and verify full untouched tool outputs survive cleanly
    var reloadedJson = await csa.loadStoredConversationsUnified(env.ctx);
    var reloadedList = JSON.parse(reloadedJson);
    assert.strictEqual(reloadedList.length, 2);
    var reloadedA = reloadedList.find(function isA(c) { return c.id === 'conv_a_prc'; });
    assert.ok(reloadedA && reloadedA.messages[1].content.startsWith('FULL_OUTPUT_'), 'Full stored tool output survives per-chat offload & reload');

    // Verify dirty-only flush via host scheduler & deactivate path WITHOUT forced dirtyIds (T12)
    var reloadedB = reloadedList.find(function findReloadedB(c) { return c.id === 'conv_b_prc'; });
    var updatedA = Object.assign({}, reloadedA, { updatedAt: 3000, title: 'Updated First Thread' });
    csv.scheduleHostSaveConversations({ conversations: JSON.stringify([updatedA, reloadedB]) }, env.ctx, 5000);
    var dirtyBefore = csv.getDirtyConversationIds();
    assert.ok(dirtyBefore.indexOf('conv_a_prc') !== -1);
    var flushRes = await csv.flushDirtyConversations(env.ctx, { thresholdBytes: 600 });
    assert.strictEqual(flushRes.result.writtenCount, 1, 'Dirty-only flush writes ONLY the modified conversation without manual dirtyIds override (T12)');

    // Verify partial single-chat flush updates ONLY the targeted offloaded chat file
    var partialUpdatedB = Object.assign({}, convB, { updatedAt: 3500, title: 'Partial B Update' });
    csv.scheduleHostSaveConversations({
      changedIds: ['conv_b_prc'],
      partialConversations: JSON.stringify([partialUpdatedB])
    }, env.ctx, 5000);
    var partialFlushRes = await csv.flushDirtyConversations(env.ctx, { thresholdBytes: 600 });
    assert.strictEqual(partialFlushRes.result.writtenCount, 1, 'Partial single-chat flush writes ONLY conv_b_prc');
    var afterPartialRaw = JSON.parse(await csa.loadStoredConversationsUnified(env.ctx));
    var afterPartialB = afterPartialRaw.find(function findPartialB(c) { return c.id === 'conv_b_prc'; });
    assert.strictEqual(afterPartialB.title, 'Partial B Update', 'Partial flush persists updated conversation cleanly');

    // Verify concurrent atomic writes on the same conversation ID serialize cleanly with unique .tmp paths (zero ENOENT rename races)
    var current = await jcs.readFullJsonlConversation(chatsDir, convA.id);
    await assert.rejects(csa.saveConversationFileAtomic(chatsDir, convA), /Stale conversation revision/);
    var concurrentWrites = [];
    for (var cw = 1; cw <= 6; cw++) {
      var raceConv = Object.assign({}, current, { revision: current.revision + cw - 1, updatedAt: 4000 + cw, title: 'Concurrent Revision ' + cw });
      concurrentWrites.push(csa.saveConversationFileAtomic(chatsDir, raceConv));
    }
    var raceResults = await Promise.all(concurrentWrites);
    for (var rw = 0; rw < raceResults.length; rw++) {
      assert.strictEqual(raceResults[rw].ok, true, 'Concurrent atomic write #' + (rw + 1) + ' succeeded without ENOENT race');
    }
    var postRaceRaw = JSON.parse(await csa.loadStoredConversationsUnified(env.ctx));
    var postRaceA = postRaceRaw.find(function findRaceA(c) { return c.id === 'conv_a_prc'; });
    assert.strictEqual(postRaceA.title, 'Concurrent Revision 6', 'Serialized atomic writes preserve final ordered revision');

    await fs.promises.writeFile(path.join(chatsDir, 'stale.json.tmp.99999.1'), 'partial', 'utf8');
    var sweepUniqueRes = await csa.sweepStaleChatTempFiles(env.ctx.globalStorageUri);
    assert.strictEqual(sweepUniqueRes.deleted, 1, 'Sweep removes unique .tmp.<pid> temp files on startup');

    // Verify initializeWebviewState (webviewReady) loads offloaded chats/ files instead of cleared inline '[]'
    var bootPosted = [];
    var bootWebview = { postMessage: function bootPost(m) { bootPosted.push(m); return Promise.resolve(true); } };
    await cbs.initializeWebviewState(bootWebview, env.ctx, null);
    var bootLoadMsg = bootPosted.find(function isLoadConv(m) { return m.type === 'loadConversations'; });
    assert.ok(bootLoadMsg, 'initializeWebviewState emits loadConversations on webviewReady');
    var bootLoadedList = JSON.parse(bootLoadMsg.conversations || '[]');
    assert.strictEqual(bootLoadedList.length, 2, 'webviewReady restores all offloaded chats from globalStorageUri/chats/');

    // Verify explicit offloaded deletion removes only the target conversation file
    await csa.deleteOffloadedConversationFile(env.ctx, 'conv_b_prc');
    var afterDelList = JSON.parse(await csa.loadStoredConversationsUnified(env.ctx));
    assert.strictEqual(afterDelList.length, 1);
    assert.strictEqual(afterDelList[0].id, 'conv_a_prc');

    // Verify concurrent transforms and reads on the same JSONL conversation never race on .idxp. page unlinks
    for (var raceRound = 1; raceRound <= 6; raceRound++) {
      var transformPromise = jcs.transformFullJsonlConversation(chatsDir, 'conv_a_prc', function updateRaceTitle(latest) {
        return Object.assign({}, latest, {
          updatedAt: 5000 + raceRound,
          title: 'Locked Round ' + raceRound
        });
      });
      var parallelResults = await Promise.all([
        transformPromise,
        csa.loadStoredConversationsUnified(env.ctx),
        jcs.readJsonlWindow(chatsDir, 'conv_a_prc', { tailUserTurns: 5 }),
        jcs.computeJsonlHeadFingerprint(chatsDir, 'conv_a_prc')
      ]);
      var loadedAfterRound = JSON.parse(parallelResults[1]);
      assert.strictEqual(loadedAfterRound.length, 1, 'Concurrent read during .idxp. generation swap returns intact chat #' + raceRound);
      assert.ok(parallelResults[2] && parallelResults[2].conversation && parallelResults[2].conversation.messages.length === 2, 'Concurrent window read preserves messages #' + raceRound);
      assert.ok(String(parallelResults[3]).indexOf('|len:') !== -1, 'Concurrent fingerprint read stays valid #' + raceRound);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// Verify slim diffs (<=50 KB raw + unified patch rendering), relative screenshots, and elimination of triple writes (R9)
async function verifySlimDiffsRelativeMediaAndNoTripleWrite() {
  // 1. Small diff keeps raw + patch; >50 KB diff strips raw while retaining unified patch (R9)
  var smallSnap = drh.buildPersistedDiffSnapshot({
    tool: 'edit_file',
    filePath: 'src/app.js',
    originalContent: 'line1\noldLine\nline3',
    newContent: 'line1\nnewLine\nline3',
    isNewFile: false
  }, 'diff_sm', { accepted: true });
  assert.strictEqual(smallSnap.rawTrimmedAboveCap, false);
  assert.ok(smallSnap.original_content.indexOf('oldLine') !== -1);
  assert.ok(smallSnap.patch && smallSnap.patch.indexOf('-oldLine') !== -1 && smallSnap.patch.indexOf('+newLine') !== -1);

  var hugeOrig = 'const padding = "' + 'a'.repeat(55000) + '";\noldTargetLine\n';
  var hugeMod = 'const padding = "' + 'a'.repeat(55000) + '";\nnewTargetLine\n';
  var slimSnap = drh.buildPersistedDiffSnapshot({
    tool: 'edit_file',
    filePath: 'src/huge.js',
    originalContent: hugeOrig,
    newContent: hugeMod,
    isNewFile: false
  }, 'diff_huge', { accepted: true });
  assert.strictEqual(slimSnap.rawTrimmedAboveCap, true, '>50 KB diff sets rawTrimmedAboveCap=true');
  assert.strictEqual(slimSnap.original_content, '', '>50 KB diff omits bloated raw original_content (R9)');
  assert.strictEqual(slimSnap.new_content, '', '>50 KB diff omits bloated raw new_content (R9)');
  assert.ok(slimSnap.patch.indexOf('-oldTargetLine') !== -1 && slimSnap.patch.indexOf('+newTargetLine') !== -1, 'Slim diff retains full unified patch');

  // Verify UI diff renderer renders slim patch cleanly without needing raw before/after
  var mockChildren = [];
  function mockElFactory(tag, cls) {
    return {
      tagName: tag,
      className: cls || '',
      style: {},
      dataset: {},
      children: [],
      classList: { add: function noopAdd() {}, contains: function noopHas() { return false; } },
      appendChild: function appFn(ch) { this.children.push(ch); },
      querySelector: function qFn() { return null; }
    };
  }
  var origDoc = globalThis.document;
  globalThis.document = {
    createElement: function createElC(tag) { return mockElFactory(tag, ''); },
    createDocumentFragment: function createFragC() { return mockElFactory('div', 'frag'); }
  };
  try {
    var parentMock = mockElFactory('div', 'parent');
    parentMock.appendChild = function pushCh(c) { mockChildren.push(c); };
    var cardRendered = udcr.renderUnifiedDiffCard({}, parentMock, slimSnap, null);
    assert.ok(cardRendered && mockChildren.length === 1, 'Unified diff renderer builds card from slim unified patch');
  } finally {
    globalThis.document = origDoc;
  }

  // 2. Relative screenshot path sanitization & webview URI resolution (R9)
  var origMediaRoot = mm.getDefaultMediaStoragePath();
  mm.setDefaultMediaStoragePath(path.join(os.tmpdir(), 'coderun-mock-media'));
  try {
    var convWithShot = [{
      id: 'c_shot',
      messages: [{
        role: 'tool',
        tool_call_id: 'tc_shot',
        result: {
          outcomeStatus: 'succeeded',
          media: { type: 'image', filePath: 'C:\\Users\\demo\\globalStorage\\media\\capture_99.png', webviewUri: 'vscode-webview://stale' }
        }
      }]
    }];
    var sanitizedShot = mus.sanitizeConversationsForStorage(convWithShot);
    assert.strictEqual(sanitizedShot[0].messages[0].result.media.filePath, 'media/capture_99.png', 'Strips local OS path to relative media/filename (R9)');

    var fakeWebview = { asWebviewUri: function asWvuC(u) { return 'vscode-webview://test/' + u.fsPath.replace(/\\/g, '/'); } };
    var hydratedShot = JSON.parse(mur.convertStoredConversationsToWebviewUris(fakeWebview, JSON.stringify(sanitizedShot)));
    assert.ok(hydratedShot[0].messages[0].result.media.webviewUri.indexOf('capture_99.png') !== -1, 'Resolves relative screenshot path via asWebviewUri on load (R9)');
  } finally {
    mm.setDefaultMediaStoragePath(origMediaRoot);
  }

  // 3. Verify webview setState & localStorage avoid triple-writing full conversations in VS Code mode
  var prevWin = globalThis.window;
  var prevLocalStorage = globalThis.localStorage;
  var capturedSetState = null;
  var capturedPostMsgs = [];
  var localStorageCalls = 0;
  uiDs.state.isVsCode = true;
  uiDs.state.conversations = [{ id: 'c_no_triple', messages: [{ role: 'user', content: 'Huge payload' }] }];
  globalThis.window = {
    VSCODE_API: {
      setState: function setStFn(s) { capturedSetState = s; },
      postMessage: function postFn(m) { capturedPostMsgs.push(m); }
    }
  };
  globalThis.localStorage = {
    setItem: function lsSet() { localStorageCalls++; },
    getItem: function lsGet() { return '[]'; }
  };
  try {
    uiStore.saveConversations();
    assert.strictEqual(capturedSetState.conversations, undefined, 'setState does NOT store full conversations array in VS Code mode');
    assert.strictEqual(localStorageCalls, 0, 'localStorage NOT written with full conversations in VS Code mode');
    assert.ok(capturedPostMsgs.some(function hasSaveMsg(m) { return m.type === 'saveConversations'; }), 'Still posts saveConversations cleanly to extension host');

    // 4. Verify sidebar MRU recent-activity ordering on load and on live message activity
    var origHooks = Object.assign({}, uiDs.hooks);
    var prevDoc = globalThis.document;
    globalThis.document = { getElementById: function gidStub() { return null; } };
    uiDs.hooks.renderSidebar = function rsNoop() {};
    uiDs.hooks.selectConversation = function scNoop() {};
    uiDs.hooks.updateModelSelectValue = function umsNoop() {};
    uiDs.hooks.updateModelStatus = function umbNoop() {};
    try {
      uiStore.loadConversationsFromExtension(JSON.stringify([
        { id: 'c_old', title: 'Oldest', createdAt: 1000, messages: [{ role: 'user', content: 'old', timestamp: 1500 }] },
        { id: 'c_newest', title: 'Newest', createdAt: 1000, updatedAt: 9000, messages: [] },
        { id: 'c_mid', title: 'Middle', createdAt: 2000, messages: [{ role: 'user', content: 'mid', timestamp: 5000 }] }
      ]), '', '');
      assert.strictEqual(uiDs.state.conversations[0].id, 'c_newest', 'Newest activity thread sits at index 0 after load');
      assert.strictEqual(uiDs.state.conversations[1].id, 'c_mid', 'Middle activity thread sits second (from message timestamp)');
      assert.strictEqual(uiDs.state.conversations[2].id, 'c_old', 'Oldest activity thread sits last');

      // New user message in c_old updates activity timestamp and promotes c_old to top (index 0)
      capturedPostMsgs.length = 0;
      uiStore.saveConversationMessage('c_old', 'user', 'Follow up on old thread');
      assert.strictEqual(uiDs.state.conversations[0].id, 'c_old', 'Using an older chat promotes it to index 0 immediately');
      assert.strictEqual(uiDs.state.conversations[1].id, 'c_newest', 'Previously newest chat moves cleanly to second position');
      assert.strictEqual(localStorageCalls, 0, 'loadConversationsFromExtension and saveConversationMessage never dump conversations to localStorage in VS Code mode');
      var lastPostMsg = capturedPostMsgs[capturedPostMsgs.length - 1];
      assert.strictEqual(lastPostMsg.type, 'saveConversationDelta');
      assert.strictEqual(lastPostMsg.conversationId, 'c_old');
      assert.ok(!lastPostMsg.conversations && !lastPostMsg.partialConversations);
      assert.strictEqual(lastPostMsg.delta.upsertMessages.length, 1);
      assert.strictEqual(lastPostMsg.delta.upsertMessages[0].content, 'Follow up on old thread');
      assert.ok(lastPostMsg.delta.upsertMessages[0].msgId);
      assert.strictEqual(uiDs.state.conversations[0].messages[0].content, 'old', 'Consecutive prompts do not overwrite each other');
    } finally {
      Object.assign(uiDs.hooks, origHooks);
      globalThis.document = prevDoc;
    }
  } finally {
    globalThis.window = prevWin;
    globalThis.localStorage = prevLocalStorage;
    uiDs.state.conversations = [];
  }
}

// Verify fast two-phase chat hydration, rich sidecar backfill, stub write immunity & deferred large tool card DOM
async function verifyLazyChatHydrationAndZeroDataLoss() {
  var tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-lazy-chat-'));
  try {
    var env = createTempStorageContext(tmpRoot);
    var chatsDir = path.join(tmpRoot, 'chats');
    var largeToolOut = 'OUT_KEEP_' + 'X'.repeat(40000);
    var conv1 = {
      id: 'conv_lazy_1',
      title: 'Thread One',
      schemaVersion: 3,
      updatedAt: 5000,
      messages: [
        { role: 'user', kind: 'user', seq: 1, content: 'Inspect database schema' },
        { role: 'assistant', kind: 'assistant', seq: 2, content: 'Checking...', tool_calls: [{ id: 'tc1', function: { name: 'runPlaywrightCode', arguments: '{}' } }] },
        { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'tc1', tool_name: 'runPlaywrightCode', content: largeToolOut, result: { output: largeToolOut, success: true, outcomeStatus: 'succeeded' } }
      ]
    };
    var conv2 = {
      id: 'conv_lazy_2',
      title: 'Thread Two',
      schemaVersion: 3,
      updatedAt: 9000,
      messages: [
        { role: 'user', kind: 'user', seq: 1, content: 'Keep every single message intact' },
        { role: 'assistant', kind: 'assistant', seq: 2, content: 'All saved safely.' }
      ]
    };

    await csa.saveConversationFileAtomic(chatsDir, conv1);
    await csa.saveConversationFileAtomic(chatsDir, conv2);
    await env.ctx.globalState.update('coderun_conversations_storage_index', { mode: 'file_offloaded', chatsDir: chatsDir });

    // 1. Legacy .meta.json without preview/messageCount is enriched without altering <convId>.json bytes
    var conv1JsonPath = path.join(chatsDir, 'conv_lazy_1.json');
    var conv1MetaPath = path.join(chatsDir, 'conv_lazy_1.meta.json');
    var rawBefore = fs.readFileSync(conv1JsonPath, 'utf8');
    fs.writeFileSync(conv1MetaPath, JSON.stringify({ id: 'conv_lazy_1', title: 'Thread One', updatedAt: 5000, schemaVersion: 3 }), 'utf8');

    await csa.reconcileChatDirectoryMeta(env.ctx.globalStorageUri);
    var rawAfter = fs.readFileSync(conv1JsonPath, 'utf8');
    assert.strictEqual(rawAfter, rawBefore, 'Backfilling .meta.json leaves <convId>.json byte-for-byte untouched');
    var enrichedMeta1 = JSON.parse(fs.readFileSync(conv1MetaPath, 'utf8'));
    assert.strictEqual(enrichedMeta1.preview, 'Inspect database schema', 'Backfilled .meta.json includes UI sidebar preview');
    assert.strictEqual(enrichedMeta1.messageCount, 3, 'Backfilled .meta.json includes messageCount');

    // 2. initializeWebviewState loads ONLY preferred active chat body + isSummaryOnly summaries + subagentCounts together
    var bootMsgs = [];
    var bootWv = { postMessage: function postBootLazy(m) { bootMsgs.push(m); return Promise.resolve(true); } };
    await cbs.initializeWebviewState(bootWv, env.ctx, null, 'conv_lazy_1');
    var loadMsg = bootMsgs.find(function isLcLazy(m) { return m.type === 'loadConversations'; });
    assert.ok(loadMsg && typeof loadMsg.subagentCounts === 'object', 'loadConversations bundles subagentCounts in same initial payload');
    var loadedArr = JSON.parse(loadMsg.conversations || '[]');
    assert.strictEqual(loadedArr.length, 2);
    var loadedOne = loadedArr.find(function isL1(c) { return c.id === 'conv_lazy_1'; });
    var loadedTwo = loadedArr.find(function isL2(c) { return c.id === 'conv_lazy_2'; });
    assert.ok(loadedOne && !loadedOne.isSummaryOnly && loadedOne.messages.length === 3, 'Active preferred chat hydrates with full messages and tool results');
    assert.ok(loadedTwo && loadedTwo.isSummaryOnly === true && loadedTwo.preview === 'Keep every single message intact', 'Inactive chat loads as lightweight summary without reading full body');

    // 3. Summary-stub overwrite immunity (host + UI guards)
    await csv.saveConversations({
      conversations: JSON.stringify([
        loadedOne,
        { id: 'conv_lazy_2', title: 'Accidental Stub', messages: [], isSummaryOnly: true }
      ])
    }, env.ctx, { thresholdBytes: 100 });
    var intactConv2 = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_lazy_2');
    assert.ok(intactConv2 && intactConv2.messages.length === 2 && intactConv2.title === 'Thread Two', 'Host blocks isSummaryOnly stub from overwriting full chat JSON on disk');

    var uiStubPosts = [];
    var prevWinL = globalThis.window;
    uiDs.state.isVsCode = true;
    uiDs.state.conversations = [{ id: 'conv_lazy_2', title: 'Summary', messages: [], isSummaryOnly: true }];
    globalThis.window = {
      VSCODE_API: {
        setState: function setStL() {},
        postMessage: function postL(m) { uiStubPosts.push(m); }
      }
    };
    try {
      uiStore.saveConversations('conv_lazy_2');
      assert.strictEqual(uiStubPosts.length, 0, 'UI saveConversations refuses to post an isSummaryOnly stub');
    } finally {
      globalThis.window = prevWinL;
      uiDs.state.conversations = [];
    }

    // 4. On-demand single chat hydration, rename without losing messages, and clean single delete
    var singleMsgs = [];
    var singleWv = { postMessage: function postSingle(m) { singleMsgs.push(m); return Promise.resolve(true); } };
    var loadSingleRes = await csv.loadAndSendSingleConversation(singleWv, env.ctx, 'conv_lazy_2');
    assert.strictEqual(loadSingleRes.ok, true);
    var singleEv = singleMsgs.find(function isSgl(m) { return m.type === 'singleConversationLoaded'; });
    assert.ok(singleEv && singleEv.conversation && singleEv.conversation.messages.length === 2, 'requestSingleConversation hydrates full chat on demand');

    var renRes = await csv.renameConversationOnHost(env.ctx, 'conv_lazy_2', 'Renamed Thread Two');
    assert.strictEqual(renRes.ok, true);
    var afterRen = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_lazy_2');
    assert.strictEqual(afterRen.title, 'Renamed Thread Two', 'renameConversationOnHost updates title in .json');
    assert.strictEqual(afterRen.messages.length, 2, 'renameConversationOnHost preserves all messages');

    await csv.deleteConversationOnHost(env.ctx, 'conv_lazy_1');
    var afterDel = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_lazy_1');
    assert.strictEqual(afterDel, null, 'deleteConversationOnHost removes deleted chat file');
    assert.ok(await csa.loadSingleOffloadedConversation(env.ctx, 'conv_lazy_2'), 'deleteConversationOnHost leaves surviving chat intact');

    // 5. Large closed historical tool card keeps header/status synchronous and hydrates full >32KB body on toggle
    var prevDocT = globalThis.document;
    globalThis.document = {
      createElement: function createMockDocEl(tag) { return createVmMockElement(tag, ''); },
      createDocumentFragment: function createMockFrag() { return createVmMockElement('div', 'frag'); }
    };
    try {
      var bodyEl = createVmMockElement('div', 'cr-bot-body');
      var msgListEl = createVmMockElement('div', 'cr-msg-list');
      var replayState = { isHistoryReplay: true, toolCards: {} };
      var card = tcr.appendToolCard(replayState, msgListEl, bodyEl, 'k_lazy_tc', 'runPlaywrightCode', { cmd: 'run' }, 'success', { output: largeToolOut });
      assert.ok(card && card.dataset.deferredBody === '1', 'Closed >32KB historical tool card defers heavy <pre> body construction');
      var cardBodyEl = card.querySelector('.cr-tool-card-body');
      var resBox = cardBodyEl && cardBodyEl.querySelector('.cr-tool-card-result');
      assert.ok(resBox, 'Closed >32KB historical tool card includes result container element');
      assert.strictEqual(resBox.innerHTML, '', 'Deferred large result HTML is empty before toggle');
      card.open = true;
      card._hydrateDeferredBody();
      assert.strictEqual(card.dataset.deferredBody, '0', 'Opening card hydrates deferred body cleanly');
      assert.ok(resBox.innerHTML.indexOf(largeToolOut) !== -1, 'Hydrated tool card renders complete un-truncated output');
    } finally {
      globalThis.document = prevDocT;
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export async function runStorageAdapterAndUiParityTests() {
  await verifyAtomicPerChatOffloadAndDirtyFlush();
  await verifySlimDiffsRelativeMediaAndNoTripleWrite();
  await verifyLazyChatHydrationAndZeroDataLoss();
  console.log('✓ PR C Passed: Atomic temp+rename offload, .meta.json index, Windows retry/sweep, dirty-only flush, slim <=50KB diffs, relative media URIs, and triple-write removal verified.');
}
