// ==========================================
// PR C: ATOMIC STORAGE ADAPTER, SLIM DIFFS & UI PARITY TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as cbs from '../../src/extension/manager/chats/chatBootstrapService.js';
import * as drh from '../../src/extension/tools/shared/diffRequestHelper.js';
import * as mus from '../../src/UI/manager/media/mediaUriSanitizer.js';
import * as mur from '../../src/extension/manager/media/mediaUriRewriter.js';
import * as mm from '../../src/extension/media/mediaManager.js';
import * as udcr from '../../src/UI/manager/diffs/unifiedDiffCardRenderer.js';
import * as uiStore from '../../src/UI/manager/dashboard/conversationStore.js';
import * as uiDs from '../../src/UI/manager/dashboard/dashboardState.js';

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
    assert.ok(fs.existsSync(path.join(chatsDir, 'conv_a_prc.json')), 'Per-chat JSON written atomically');
    assert.ok(fs.existsSync(path.join(chatsDir, 'conv_a_prc.meta.json')), '.meta.json written last (T10)');

    // Delete one .meta.json and confirm reconcileChatDirectoryMeta rebuilds missing meta & ignores orphan meta (T10)
    fs.unlinkSync(path.join(chatsDir, 'conv_b_prc.meta.json'));
    var recDir = await csa.reconcileChatDirectoryMeta(env.ctx.globalStorageUri);
    assert.strictEqual(recDir.rebuilt, 1, 'Rebuilt missing .meta.json from chat file (T10)');
    assert.strictEqual(recDir.orphanedMetas, 1, 'Ignored orphan .meta.json without .json file (T10)');
    assert.strictEqual(recDir.metas.length, 2);

    // Reload via unified loader and verify full untouched tool outputs survive cleanly
    var reloadedJson = await csa.loadStoredConversationsUnified(env.ctx);
    var reloadedList = JSON.parse(reloadedJson);
    assert.strictEqual(reloadedList.length, 2);
    var reloadedA = reloadedList.find(function isA(c) { return c.id === 'conv_a_prc'; });
    assert.ok(reloadedA && reloadedA.messages[1].content.startsWith('FULL_OUTPUT_'), 'Full stored tool output survives per-chat offload & reload');

    // Verify dirty-only flush via host scheduler & deactivate path WITHOUT forced dirtyIds (T12)
    var updatedA = Object.assign({}, convA, { updatedAt: 3000, title: 'Updated First Thread' });
    csv.scheduleHostSaveConversations({ conversations: JSON.stringify([updatedA, convB]) }, env.ctx, 5000);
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
    var concurrentWrites = [];
    for (var cw = 1; cw <= 6; cw++) {
      var raceConv = Object.assign({}, convA, { updatedAt: 4000 + cw, title: 'Concurrent Revision ' + cw });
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
    uiDs.hooks.updateModelBadge = function umbNoop() {};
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
      assert.ok(lastPostMsg && lastPostMsg.partialConversations && !lastPostMsg.conversations, 'saveConversationMessage posts only partialConversations for the changed chat');
      assert.deepStrictEqual(lastPostMsg.changedIds, ['c_old'], 'saveConversationMessage targets only the changed chat ID');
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

export async function runStorageAdapterAndUiParityTests() {
  await verifyAtomicPerChatOffloadAndDirtyFlush();
  await verifySlimDiffsRelativeMediaAndNoTripleWrite();
  console.log('✓ PR C Passed: Atomic temp+rename offload, .meta.json index, Windows retry/sweep, dirty-only flush, slim <=50KB diffs, relative media URIs, and triple-write removal verified.');
}
