// ==========================================
// PHASE 3 JSONL, EXTERNAL BLOBS & INTRA-TURN CHUNKING TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as ur from 'url';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as jcs from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as tb from '../../src/extension/repository/chats/toolBlobStore.js';
import * as jms from '../../src/extension/manager/chats/jsonlMigrationService.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as hh from '../../src/extension/manager/chats/hydrateChatHistoryFromStorage.js';

function createTempPhase3Env(prefix) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'cr-p3-'));
  var store = Object.create(null);
  var posted = [];
  var ctx = {
    globalStorageUri: { fsPath: root, path: root },
    globalState: {
      get: function getKey(key, fallbackVal) {
        return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallbackVal;
      },
      update: async function updateKey(key, val) {
        store[key] = val;
      }
    }
  };
  var webview = {
    asWebviewUri: function asWebviewUri(uriVal) {
      var p = (uriVal && (uriVal.fsPath || uriVal.path || uriVal)) || '';
      return { toString: function toStr() { return 'vscode-webview://local/' + String(p).replace(/\\/g, '/'); } };
    },
    postMessage: async function capturePost(msg) {
      posted.push(msg);
      return true;
    }
  };
  return { root: root, ctx: ctx, webview: webview, posted: posted, store: store };
}

function buildConversationFixture(convId, turnCount, hugeToolText) {
  var msgs = [];
  var seq = 0;
  for (var t = 1; t <= turnCount; t++) {
    seq += 1;
    msgs.push({
      role: 'user',
      kind: 'user',
      seq: seq,
      msgId: 'm_' + seq,
      content: 'Prompt turn #' + t,
      timestamp: 1700000000000 + seq * 100
    });
    var tcId = 'tc_p3_' + t;
    seq += 1;
    msgs.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq,
      msgId: 'm_' + seq,
      content: 'Answer #' + t,
      thinking: 'Thought #' + t,
      thinkingKey: 'thinking',
      tool_calls: [{ id: tcId, type: 'function', function: { name: 'run_terminal', arguments: '{"command":"echo"}' } }],
      timestamp: 1700000000000 + seq * 100
    });
    var outBody = (hugeToolText && t === turnCount) ? hugeToolText : ('Output turn #' + t);
    seq += 1;
    msgs.push({
      role: 'tool',
      kind: 'tool',
      seq: seq,
      msgId: 'm_' + seq,
      tool_call_id: tcId,
      tool_name: 'run_terminal',
      content: 'Tool: run_terminal\nSuccess: true\nContent:' + outBody,
      media: t === 1 ? { type: 'image', filePath: 'media/first.png' } : undefined,
      result: {
        success: true,
        content: outBody,
        diffSnapshot: { filePath: 'src/a.js', patch: '@@ -1 +1 @@\n+x' },
        permissionRecord: { id: 'perm_' + t, decision: 'allow', tool: 'run_terminal' },
        checkpoint_id: 'cp_' + t
      },
      timestamp: 1700000000000 + seq * 100
    });
  }
  return {
    id: convId,
    title: 'Phase 3 Test Thread',
    createdAt: 1700000000000,
    updatedAt: 1700000000000 + seq * 100,
    schemaVersion: 4,
    _nextSeq: seq + 1,
    messages: msgs
  };
}

// Vector 123: Byte-exact JSONL write, windowed read, backward paging & crash index self-healing
async function verifyJsonlWindowAndSelfHealingIndex() {
  var env = createTempPhase3Env('cr-p3-jsonl-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var bigOut = 'L'.repeat(75000);
    var conv = buildConversationFixture('conv_p3_win', 60, bigOut); // 180 msgs

    var writeRes = await jcs.writeFullJsonlConversation(chatsDir, conv);
    assert.strictEqual(writeRes.ok, true);
    assert.strictEqual(writeRes.messageCount, 180);

    var p = jcs.resolveJsonlPaths(chatsDir, 'conv_p3_win');
    assert.ok(fs.existsSync(p.headPath) && fs.existsSync(p.jsonlPath) && fs.existsSync(p.idxPath) && fs.existsSync(p.metaPath));

    var winRes = await jcs.readJsonlWindow(chatsDir, 'conv_p3_win', { tailUserTurns: 10, minMessagesToWindow: 80 });
    assert.strictEqual(winRes.conversation.isWindowed, true);
    assert.strictEqual(winRes.conversation.hasMoreOlder, true);
    assert.strictEqual(winRes.conversation.windowStartIndex, 150);
    assert.strictEqual(winRes.conversation.messages.length, 30);
    assert.strictEqual(winRes.conversation.messages[0].role, 'user');
    assert.ok(winRes.conversation.messages[29].result.blobRef, '>64 KB tool result externalized into blobRef');

    var p1 = await jcs.extractOlderJsonlWindow(chatsDir, 'conv_p3_win', { beforeSeq: winRes.conversation.windowStartSeq, maxTurns: 25 });
    var p2 = await jcs.extractOlderJsonlWindow(chatsDir, 'conv_p3_win', { beforeSeq: p1.windowStartSeq, maxTurns: 25 });
    assert.strictEqual(p1.olderMessages.length, 75);
    assert.strictEqual(p2.olderMessages.length, 75);
    assert.strictEqual(p2.hasMoreOlder, false);

    var stitched = p2.olderMessages.concat(p1.olderMessages, winRes.conversation.messages);
    assert.strictEqual(stitched.length, 180);
    for (var i = 0; i < 180; i++) {
      assert.strictEqual(stitched[i].seq, conv.messages[i].seq);
    }

    var staleIndexConv = buildConversationFixture('conv_p3_stale_idx', 1, null);
    await jcs.writeFullJsonlConversation(chatsDir, staleIndexConv);
    var staleIndexPaths = jcs.resolveJsonlPaths(chatsDir, 'conv_p3_stale_idx');
    fs.appendFileSync(staleIndexPaths.jsonlPath, JSON.stringify({
      role: 'user',
      kind: 'user',
      seq: 4,
      msgId: 'stale_idx_4',
      content: 'Committed JSONL line with stale index'
    }) + '\n', 'utf8');
    var healedAppend = await jcs.readFullJsonlConversation(chatsDir, 'conv_p3_stale_idx');
    assert.strictEqual(healedAppend.messages.length, 4, 'Existing index is rebuilt when JSONL bytes advanced before index commit');
    assert.strictEqual(healedAppend.messages[3].seq, 4);

    // Delete .idx.json & append truncated partial crash line -> verify lossless index rebuild
    fs.unlinkSync(p.idxPath);
    fs.appendFileSync(p.jsonlPath, '{"role":"user","seq":999,"unterminated', 'utf8');
    var healedWin = await jcs.readJsonlWindow(chatsDir, 'conv_p3_win', { tailUserTurns: 10, minMessagesToWindow: 80 });
    assert.strictEqual(healedWin.index.entryCount, 180, 'Rebuilt index skips truncated crash tail and recovers all 180 msgs');
    assert.ok(fs.existsSync(p.idxPath), 'Missing .idx.json recreated automatically');

    console.log('  [PASS] Phase 3 JSONL byte-range windowing & crash index recovery verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyInitialOffloadMigratesAllChats() {
  var env = createTempPhase3Env('cr-p3-offload-transition-');
  try {
    var conversations = [
      { id: 'conv_p3_unchanged', title: 'Unchanged', messages: [{ role: 'user', content: 'Older chat' }] },
      buildConversationFixture('conv_p3_changed', 20, null)
    ];
    await env.ctx.globalState.update('coderun_conversations', JSON.stringify(conversations));

    var result = await csa.saveStoredConversationsUnified(env.ctx, conversations, {
      thresholdBytes: 1,
      dirtyIds: { conv_p3_changed: true }
    });
    var loaded = JSON.parse(await csa.loadStoredConversationsUnified(env.ctx));

    assert.strictEqual(result.mode, 'file_offloaded');
    assert.deepStrictEqual(loaded.map(function getConversationId(conv) { return conv.id; }).sort(), [
      'conv_p3_changed',
      'conv_p3_unchanged'
    ], 'Initial offload migrates clean chats before clearing inline storage');
    assert.strictEqual(env.store.coderun_conversations, '[]');

    var changedPaths = jcs.resolveJsonlPaths(csa.resolveChatsDir(env.ctx.globalStorageUri), 'conv_p3_changed');
    assert.ok(fs.existsSync(changedPaths.jsonlPath), 'First offload writes JSONL payload immediately');
    assert.ok(fs.existsSync(changedPaths.idxPath) && fs.existsSync(changedPaths.headPath) && fs.existsSync(changedPaths.metaPath), 'First JSONL offload commits its index, header, and sidebar metadata');

    var windowed = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p3_changed', {
      windowOnly: true,
      tailUserTurns: 1,
      minMessagesToWindow: 10
    });
    assert.strictEqual(windowed.storageFormat, jcs.JSONL_FORMAT_VERSION, 'First offloaded chat reloads through JSONL storage');
    assert.strictEqual(windowed.isWindowed, true, 'First offloaded chat supports window-only loading immediately');
    assert.ok(windowed.messages.length < 60, 'First offloaded chat reads only the requested trailing window');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyFailedInitialOffloadPreservesInlineHistory() {
  var env = createTempPhase3Env('cr-p3-offload-failure-');
  try {
    var conversations = [{ id: 'conv_p3_failed_offload', messages: [{ role: 'user', seq: 1, content: 'Keep source intact' }] }];
    var sourcePayload = JSON.stringify(conversations);
    await env.ctx.globalState.update('coderun_conversations', sourcePayload);

    var blockedRoot = path.join(env.root, 'not-a-directory');
    fs.writeFileSync(blockedRoot, 'block chat directory creation');
    env.ctx.globalStorageUri = { fsPath: blockedRoot, path: blockedRoot };

    var failed = false;
    try {
      await csa.saveStoredConversationsUnified(env.ctx, sourcePayload, { thresholdBytes: 1 });
    } catch (offloadErr) {
      failed = true;
    }

    assert.strictEqual(failed, true, 'Failed JSONL write is surfaced to the caller');
    assert.strictEqual(env.store.coderun_conversations, sourcePayload, 'Inline source remains intact when initial JSONL offload fails');
    assert.strictEqual(env.store.coderun_conversations_storage_index, undefined, 'Offloaded mode is not committed after a failed JSONL write');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 124: O(delta) JSONL append, revision upsert, truncateFromSeq & storage index reconciliation
async function verifyJsonlDeltaAndTruncate() {
  var env = createTempPhase3Env('cr-p3-jdelta-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var conv = buildConversationFixture('conv_p3_delta', 30, null); // 90 msgs
    await jcs.writeFullJsonlConversation(chatsDir, conv);
    await env.ctx.globalState.update('coderun_conversations_storage_index', { mode: 'file_offloaded', chatsDir: chatsDir });

    var ack1 = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p3_delta',
      delta: {
        title: 'Delta Renamed Jsonl',
        upsertMessages: [
          { role: 'user', msgId: 'uim_j1', content: 'Turn 31 question' },
          { role: 'assistant', msgId: 'uim_j2', content: 'Initial reply' }
        ]
      }
    }, env.webview, env.ctx);
    assert.strictEqual(ack1.ok, true);
    assert.strictEqual(ack1.totalMessageCount, 92);
    assert.strictEqual(ack1.seqAssigns[1].seq, 92);

    // A non-prefix replacement needs the current revision and an explicit edit target.
    var ackRev = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p3_delta',
      delta: {
        baseRevision: ack1.conversation.revision,
        editMessageId: 'uim_j2',
        upsertMessages: [
          { role: 'assistant', seq: 92, msgId: 'uim_j2', content: 'Final reply revised', thinking: 'Added deep trace' }
        ]
      }
    }, env.webview, env.ctx);
    assert.strictEqual(ackRev.totalMessageCount, 92, 'Revision upsert keeps exact count without duplicating');

    var loadedWindow = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p3_delta', { windowOnly: true, tailUserTurns: 5, minMessagesToWindow: 80 });
    var lastMsg = loadedWindow.messages[loadedWindow.messages.length - 1];
    assert.strictEqual(lastMsg.content, 'Final reply revised');
    assert.strictEqual(lastMsg.thinking, 'Added deep trace');
    assert.strictEqual(lastMsg.contentVersions[0].content, 'Initial reply');

    // Explicit truncateFromSeq rewinds 91..92 cleanly
    var truncRes = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p3_delta',
      delta: { truncateFromSeq: 91 }
    }, env.webview, env.ctx);
    assert.strictEqual(truncRes.totalMessageCount, 90, 'truncateFromSeq removes tail turns from .jsonl');

    // Reconcile directory treats .head.json/.idx.json cleanly without false phantom chats
    var rec = await csa.reconcileChatDirectoryMeta(env.ctx.globalStorageUri);
    assert.strictEqual(rec.metas.length, 1, 'One jsonl_v1 conversation meta recognized without .head/.idx noise');
    assert.strictEqual(rec.metas[0].storageFormat, jcs.JSONL_FORMAT_VERSION);

    console.log('  [PASS] Phase 3 O(delta) JSONL append, revision upsert, truncateFromSeq & reconcile verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 125: Content-addressed tool blobs, integrity checks, safe GC & missing blob fallback
async function verifyExternalBlobsGcAndFallback() {
  var env = createTempPhase3Env('cr-p3-blobs-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var sharedHugeText = 'TERMINAL_LINE_' + 'X'.repeat(80000);
    var markdownVisual = '![Screenshot](https://example.com/a.png)\n' + 'V'.repeat(80000);
    var convA = buildConversationFixture('conv_blob_a', 2, sharedHugeText);
    var convB = buildConversationFixture('conv_blob_b', 2, sharedHugeText);
    convA.messages[5].content = sharedHugeText;
    convB.messages[5].content = sharedHugeText;
    convB.messages[2].result.content = markdownVisual; // structured result sidecar
    var convC = buildConversationFixture('conv_blob_c', 2, sharedHugeText);
    convC.messages[5].content = sharedHugeText;

    await jcs.writeFullJsonlConversation(chatsDir, convA);
    await jcs.writeFullJsonlConversation(chatsDir, convB);
    await env.ctx.globalState.update('coderun_conversations_storage_index', { mode: 'file_offloaded', chatsDir: chatsDir });

    var blobsDir = tb.resolveBlobsDir(chatsDir);
    var blobFiles = fs.readdirSync(blobsDir);
    assert.strictEqual(blobFiles.length, 2, 'Repeated terminal text shares one blob alongside the visual result');
    var sharedHash = tb.computeTextSha256(sharedHugeText);
    assert.ok(blobFiles.includes(sharedHash + '.txt'));

    // IPC blob loader returns exact full text
    env.posted.length = 0;
    await csv.loadAndSendToolOutputBlob({ conversationId: 'conv_blob_a', cardKey: 'ck_1', hash: sharedHash }, env.webview, env.ctx);
    assert.strictEqual(env.posted[0].type, 'toolOutputBlobLoaded');
    assert.strictEqual(env.posted[0].content, sharedHugeText);
    assert.strictEqual(env.posted[0].missing, false);

    // Same-size blob corruption must not pass content-addressed deduplication.
    var sharedBlobPath = path.join(blobsDir, sharedHash + '.txt');
    fs.writeFileSync(sharedBlobPath, 'Z'.repeat(Buffer.byteLength(sharedHugeText)), 'utf8');
    var repairedBlob = await tb.writeToolTextBlob(chatsDir, sharedHugeText);
    assert.strictEqual(repairedBlob.deduplicated, false, 'Same-size corrupt blob is replaced instead of deduplicated');
    assert.strictEqual((await tb.readToolTextBlob(chatsDir, sharedHash)).content, sharedHugeText);

    // Refuse garbage collection when a stored message payload cannot be scanned safely.
    var convBJsonlPath = path.join(chatsDir, 'conv_blob_b.jsonl');
    var convBJsonlRaw = fs.readFileSync(convBJsonlPath, 'utf8');
    fs.writeFileSync(convBJsonlPath, '{invalid\n', 'utf8');
    var abortedGc = await tb.garbageCollectUnreferencedBlobs(chatsDir);
    assert.strictEqual(abortedGc.aborted, true, 'Unreadable message payload aborts blob GC to protect unknown references');
    assert.strictEqual(fs.existsSync(sharedBlobPath), true, 'Blob is retained when reference scan is incomplete');
    fs.writeFileSync(convBJsonlPath, convBJsonlRaw, 'utf8');

    // Blob GC waits until active JSONL writes finish, preventing deletion between blob creation and transcript commit.
    await tb.beginBlobStorageWrite();
    var gcFinishedWhileWriterActive = false;
    var concurrentGc = tb.garbageCollectUnreferencedBlobs(chatsDir).then(function markGcFinished(result) {
      gcFinishedWhileWriterActive = true;
      return result;
    });
    try {
      assert.strictEqual(gcFinishedWhileWriterActive, false, 'Blob GC is blocked by an active JSONL writer');
    } finally {
      tb.endBlobStorageWrite();
    }
    await concurrentGc;
    assert.strictEqual(gcFinishedWhileWriterActive, true, 'Blob GC resumes after the active writer commits');

    // Visual results must rehydrate before the webview renders them.
    var bWindow = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_blob_b', { windowOnly: true, minMessagesToWindow: 80 });
    assert.strictEqual(bWindow.messages[2].result.content, markdownVisual, 'Visual tool output is restored exactly');

    // Deleting Chat A keeps shared blob alive for Chat B
    await csv.deleteConversationOnHost(env.ctx, 'conv_blob_a');
    assert.strictEqual(fs.existsSync(path.join(blobsDir, sharedHash + '.txt')), true, 'Ref-counted blob GC keeps blob used by Chat B');

    // Removing the blob manually produces graceful missing fallback instead of crashing
    fs.unlinkSync(path.join(blobsDir, sharedHash + '.txt'));
    var hydratedMissing = await jcs.readFullJsonlConversation(chatsDir, 'conv_blob_b', { hydrateBlobs: true });
    var missingTool = hydratedMissing.messages[hydratedMissing.messages.length - 1];
    assert.strictEqual(missingTool.result.blobMissing, true);
    assert.ok(missingTool.result.content.indexOf('[Output unavailable: external blob missing on disk]') !== -1);

    // A present but corrupt blob is rejected rather than returned as valid tool output.
    fs.writeFileSync(sharedBlobPath, 'Z'.repeat(Buffer.byteLength(sharedHugeText)), 'utf8');
    var hydratedCorrupt = await jcs.readFullJsonlConversation(chatsDir, 'conv_blob_b', { hydrateBlobs: true });
    var corruptTool = hydratedCorrupt.messages[hydratedCorrupt.messages.length - 1];
    assert.strictEqual(corruptTool.result.blobCorrupted, true);
    assert.ok(corruptTool.result.content.indexOf('[Output integrity check failed: external blob SHA-256 mismatch]') !== -1);

    // Re-write blob & delete Chat B -> GC removes unreferenced blob cleanly
    await jcs.writeFullJsonlConversation(chatsDir, convC);
    assert.strictEqual(fs.readdirSync(blobsDir).length, 2);
    await csv.deleteConversationOnHost(env.ctx, 'conv_blob_b');
    await csv.deleteConversationOnHost(env.ctx, 'conv_blob_c');
    assert.strictEqual(fs.readdirSync(blobsDir).length, 0, 'Unreferenced blobs cleaned up on delete');

    console.log('  [PASS] Phase 3 >64 KB blobs, ref-counted GC & missing-blob fallback verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 126: Lazy v4 .json -> jsonl_v1 migration, host_authoritative hydration & UI chunking contracts
async function verifyMigrationHydrationAndUiChunking() {
  var env = createTempPhase3Env('cr-p3-mig-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var bigOutput = 'BIG_MIG_TEXT_' + 'M'.repeat(72000);
    var conv = buildConversationFixture('conv_p3_mig', 5, bigOutput); // 15 msgs
    await csa.saveConversationFileAtomic(chatsDir, conv);
    await env.ctx.globalState.update('coderun_conversations_storage_index', { mode: 'file_offloaded', chatsDir: chatsDir });
    assert.ok(fs.existsSync(path.join(chatsDir, 'conv_p3_mig.json')), 'Starts as legacy v4 .json');

    var migRes = await jms.migrateSingleChatToJsonl(env.ctx, 'conv_p3_mig');
    assert.strictEqual(migRes.migrated, true);
    assert.strictEqual(migRes.messageCount, 15);
    assert.strictEqual(fs.existsSync(path.join(chatsDir, 'conv_p3_mig.json')), false, 'Legacy .json unlinked after backup + verification');
    assert.ok(fs.readdirSync(path.join(env.root, 'backups')).length >= 1, 'Pre-migration backup preserved');

    // Hydrate in host_authoritative mode with empty UI history and skipBlobsUpToSeq
    var hydratedAuth = await hh.hydrateHistoryFromStorageAsync(env.ctx, 'conv_p3_mig', [], {
      historyMode: 'host_authoritative',
      skipBlobsUpToSeq: 12
    });
    assert.strictEqual(hydratedAuth.length, 15, 'host_authoritative loads all 15 msgs even with empty IPC history');
    assert.strictEqual(hydratedAuth[14].result.content, bigOutput, 'Post-checkpoint >64 KB blob hydrated cleanly for LLM');

    // Check UI modules expose intra-turn step chunking, blob handlers, and lightweight startChat
    var here = path.dirname(ur.fileURLToPath(import.meta.url));
    var loaderSrc = fs.readFileSync(path.resolve(here, '../../src/UI/manager/chats/chatHistoryLoader.js'), 'utf8');
    var cardSrc = fs.readFileSync(path.resolve(here, '../../src/UI/manager/tools/toolCardRenderer.js'), 'utf8');
    var streamSrc = fs.readFileSync(path.resolve(here, '../../src/UI/manager/chats/chatStreamEngine.js'), 'utf8');
    assert.ok(loaderSrc.indexOf('cr-window-chunk') !== -1 && loaderSrc.indexOf('partitionMessagesIntoWindowChunks') !== -1, 'UI supports Reels-style step chunking');
    assert.ok(cardSrc.indexOf('requestToolOutputBlob') !== -1 && cardSrc.indexOf('handleToolOutputBlobLoaded') !== -1, 'UI tool cards hydrate external blobs lazily');
    assert.ok(streamSrc.indexOf('host_authoritative') !== -1, 'Webview startChat skips redundant history serialization when host-authoritative');

    console.log('  [PASS] Phase 3 v4 -> jsonl_v1 migration, host_authoritative hydration & UI chunking verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyLegacyStreamingAndPagedIndexUpgrade() {
  var env = createTempPhase3Env('cr-p3-streamed-legacy-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    await fs.promises.mkdir(chatsDir, { recursive: true });
    var legacyConv = buildConversationFixture('conv_p3_streamed_legacy', 200, null);
    var legacyPath = path.join(chatsDir, 'conv_p3_streamed_legacy.json');
    var legacySerialized = JSON.stringify(legacyConv);
    fs.writeFileSync(legacyPath, legacySerialized, 'utf8');
    await env.ctx.globalState.update('coderun_conversations_storage_index', {
      mode: 'file_offloaded',
      chatsDir: chatsDir
    });

    var originalReadFile = fs.promises.readFile;
    async function rejectWholeLegacyRead(filePath) {
      if (path.resolve(String(filePath)) === path.resolve(legacyPath)) {
        throw new Error('Legacy transcript must not be read as a whole string');
      }
      return await Reflect.apply(originalReadFile, fs.promises, arguments);
    }
    fs.promises.readFile = rejectWholeLegacyRead;
    try {
      var reconciled = await csa.reconcileChatDirectoryMeta(env.ctx.globalStorageUri);
      assert.strictEqual(reconciled.metas[0].messageCount, 600, 'Missing legacy metadata is rebuilt with streamed message counting');
      var legacyWindow = await csa.loadSingleOffloadedConversation(env.ctx, legacyConv.id, {
        windowOnly: true,
        tailUserTurns: 5,
        minMessagesToWindow: 80
      });
      assert.strictEqual(legacyWindow.isWindowed, true);
      assert.strictEqual(legacyWindow.totalMessageCount, 600);
      assert.strictEqual(legacyWindow.messages.length, 15, 'Legacy first-open keeps only the requested trailing turns');

      var longRunMessages = [{ role: 'user', seq: 1, content: 'Long-running task' }];
      for (var longRunIndex = 0; longRunIndex < 100; longRunIndex++) {
        longRunMessages.push({
          role: 'assistant',
          seq: longRunIndex + 2,
          content: 'Completed agent step ' + longRunIndex
        });
      }
      var longRunPath = path.join(chatsDir, 'conv_p3_long_single_turn.json');
      fs.writeFileSync(longRunPath, JSON.stringify({
        id: 'conv_p3_long_single_turn',
        messages: longRunMessages
      }), 'utf8');
      var longRunWindow = await jcs.readLegacyJsonConversationWindow(longRunPath, {
        directLoadMaxMessages: 30,
        tailUserTurns: 5
      });
      assert.strictEqual(longRunWindow.messages.length, 30, 'A single long agent turn remains bounded by the message cap');
      assert.strictEqual(longRunWindow.hasMoreOlder, true);

      var migration = await jms.migrateSingleChatToJsonl(env.ctx, legacyConv.id);
      assert.strictEqual(migration.migrated, true, 'Legacy migration consumes a message stream without loading the chat JSON');
      assert.strictEqual(migration.messageCount, 600);
    } finally {
      fs.promises.readFile = originalReadFile;
    }

    assert.strictEqual(fs.existsSync(legacyPath), false, 'Legacy source is removed only after streamed JSONL verification');
    var migrated = await jcs.readFullJsonlConversation(chatsDir, legacyConv.id);
    assert.strictEqual(migrated.messages.length, 600);
    assert.deepStrictEqual(migrated.messages, JSON.parse(legacySerialized).messages, 'Stream migration preserves every stored message field');
    var indexManifest = JSON.parse(fs.readFileSync(path.join(chatsDir, 'conv_p3_streamed_legacy.idx.json'), 'utf8'));
    assert.strictEqual(indexManifest.version, 2);
    assert.strictEqual(indexManifest.entryCount, 600);
    assert.ok(indexManifest.pages.length > 1, 'Large chat index is stored as bounded pages');
    assert.ok(fs.readdirSync(path.join(env.root, 'backups')).length > 0, 'Streamed source backup is retained');

    var legacyIndexConv = buildConversationFixture('conv_p3_v1_index', 3, null);
    await jcs.writeFullJsonlConversation(chatsDir, legacyIndexConv);
    var legacyIndexPaths = jcs.resolveJsonlPaths(chatsDir, legacyIndexConv.id);
    var jsonlPayload = fs.readFileSync(legacyIndexPaths.jsonlPath, 'utf8');
    var legacyEntries = [];
    var byteOffset = 0;
    var jsonlLines = jsonlPayload.split('\n');
    for (var lineIndex = 0; lineIndex < jsonlLines.length - 1; lineIndex++) {
      var line = jsonlLines[lineIndex] + '\n';
      var message = JSON.parse(jsonlLines[lineIndex]);
      var lineLength = Buffer.byteLength(line, 'utf8');
      legacyEntries.push({
        s: message.seq || 0,
        id: message.msgId || '',
        r: message.role || '',
        k: message.kind || message.role || '',
        tc: message.role === 'tool' ? message.tool_call_id || '' : '',
        o: byteOffset,
        l: lineLength,
        u: message.role === 'user' ? 1 : 0,
        b: []
      });
      byteOffset += lineLength;
    }
    fs.writeFileSync(legacyIndexPaths.idxPath, JSON.stringify({
      version: 1,
      convId: legacyIndexConv.id,
      fileBytes: byteOffset,
      deadBytes: 0,
      entries: legacyEntries
    }), 'utf8');
    var upgradedWindow = await jcs.readJsonlWindow(chatsDir, legacyIndexConv.id, {
      tailUserTurns: 1,
      minMessagesToWindow: 0
    });
    assert.strictEqual(upgradedWindow.index.version, 2, 'Legacy monolithic indexes are streamed into paged manifests');
    assert.strictEqual(upgradedWindow.index.entryCount, 9);
    assert.ok(!Object.prototype.hasOwnProperty.call(upgradedWindow.index, 'entries'));
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyHostAuthoritativeHydrationFailsClosed() {
  var env = createTempPhase3Env('cr-p3-hydration-fail-closed-');
  try {
    await env.ctx.globalState.update('coderun_conversations_storage_index', {
      mode: 'file_offloaded',
      chatsDir: csa.resolveChatsDir(env.ctx.globalStorageUri)
    });

    await assert.rejects(
      hh.hydrateHistoryFromStorageAsync(env.ctx, 'missing_offloaded_chat', [{ role: 'user', seq: 10, content: 'UI tail only' }], {
        historyMode: 'host_authoritative'
      }),
      /Host-authoritative history hydration failed/
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyMissingExternalBlobStopsHostHydration() {
  var env = createTempPhase3Env('cr-p3-missing-blob-hydration-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    await jcs.writeFullJsonlConversation(chatsDir, {
      id: 'conv_p3_missing_blob',
      schemaVersion: 5,
      messages: [{
        role: 'tool',
        seq: 1,
        msgId: 'missing_blob_tool',
        tool_call_id: 'missing_blob_call',
        result: {
          content: 'Tool preview',
          blobRef: {
            hash: 'a'.repeat(64),
            byteLength: 65536,
            preview: 'Tool preview'
          }
        }
      }]
    });
    await env.ctx.globalState.update('coderun_conversations_storage_index', {
      mode: 'file_offloaded',
      chatsDir: chatsDir
    });

    await assert.rejects(
      hh.hydrateHistoryFromStorageAsync(env.ctx, 'conv_p3_missing_blob', [], {
        historyMode: 'host_authoritative'
      }),
      /External tool output blob is missing/
    );
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

async function verifyFailedConversationFlushCanRetry() {
  var env = createTempPhase3Env('cr-p3-flush-retry-');
  try {
    var originalUpdate = env.ctx.globalState.update;
    var failNextConversationWrite = true;
    env.ctx.globalState.update = async function updateWithOneFailure(key, value) {
      if (key === 'coderun_conversations' && failNextConversationWrite) {
        failNextConversationWrite = false;
        throw new Error('Injected transient storage failure');
      }
      await originalUpdate(key, value);
    };

    var payload = JSON.stringify([{
      id: 'conv_p3_retry',
      title: 'Retry',
      schemaVersion: 5,
      messages: [{ role: 'user', content: 'Must survive failed save' }]
    }]);
    csv.scheduleHostSaveConversations({ conversations: payload }, env.ctx, 10000);

    var failedFlush = await csv.flushDirtyConversations(env.ctx);
    assert.strictEqual(failedFlush.result.ok, false, 'First write reports the injected persistence error');

    var retryFlush = await csv.flushDirtyConversations(env.ctx);
    assert.strictEqual(retryFlush.result.ok, true, 'Pending payload remains available to a subsequent flush');
    var saved = JSON.parse(env.store.coderun_conversations);
    assert.strictEqual(saved[0].messages[0].content, 'Must survive failed save');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 127: 5,000-message scale window open & delta latency guard
async function verifyScaleWindowAndDeltaLatency() {
  var env = createTempPhase3Env('cr-p3-scale-');
  try {
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var bigConv = buildConversationFixture('conv_p3_scale', 1700, null); // 5,100 messages
    await jcs.writeFullJsonlConversation(chatsDir, bigConv);
    await env.ctx.globalState.update('coderun_conversations_storage_index', { mode: 'file_offloaded', chatsDir: chatsDir });

    var t0 = Date.now();
    var win = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p3_scale', { windowOnly: true, tailUserTurns: 20, minMessagesToWindow: 80 });
    var openMs = Date.now() - t0;

    assert.strictEqual(win.isWindowed, true);
    assert.strictEqual(win.totalMessageCount, 5100);
    assert.strictEqual(win.messages.length, 60);

    var t1 = Date.now();
    var dAck = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p3_scale',
      delta: { upsertMessages: [{ role: 'user', msgId: 'uim_scale_last', content: 'Append on 5100-msg chat' }] }
    }, env.webview, env.ctx);
    var deltaMs = Date.now() - t1;

    assert.strictEqual(dAck.totalMessageCount, 5101);
    assert.ok(openMs < 2000 && deltaMs < 2000, '5,100-msg JSONL open (' + openMs + 'ms) and delta (' + deltaMs + 'ms) stay fast');

    // BUG-04 JSONL delta verification: conflicting seq + different msgId never overwrites existing JSONL record
    var jsonlConflictConv = {
      id: 'conv_p3_conflict',
      title: 'Conflict Guard JSONL',
      schemaVersion: 4,
      _nextSeq: 2,
      messages: [{ seq: 1, msgId: 'id1', role: 'user', kind: 'user', content: 'original jsonl text1' }]
    };
    await jcs.writeFullJsonlConversation(chatsDir, jsonlConflictConv);
    var jsonlConflictAck = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p3_conflict',
      delta: { upsertMessages: [{ seq: 1, msgId: 'different', role: 'user', content: 'overwrite attempt' }] }
    }, env.webview, env.ctx);
    assert.strictEqual(env.posted.at(-1).committed, false, 'Conflict cannot acknowledge a durable save');
    assert.ok(jsonlConflictAck.ok === false && Array.isArray(jsonlConflictAck.conflicts) && jsonlConflictAck.conflicts.length === 1, 'BUG-04 JSONL: Delta ack reports seq/msgId conflict');
    var jsonlAfterConflict = await jcs.readFullJsonlConversation(chatsDir, 'conv_p3_conflict');
    assert.strictEqual(jsonlAfterConflict.messages.length, 1);
    assert.strictEqual(jsonlAfterConflict.messages[0].msgId, 'id1', 'BUG-04 JSONL: Original msgId preserved on disk');
    assert.strictEqual(jsonlAfterConflict.messages[0].content, 'original jsonl text1', 'BUG-04 JSONL: Original content preserved on disk');

    console.log('  [PASS] Phase 3 5,100-message scale open (' + openMs + 'ms) & O(delta) save (' + deltaMs + 'ms) verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

export async function runPhase3JsonlAndBlobsTests() {
  console.log('\n[Running Phase 3 JSONL, External Blobs & Intra-Turn Chunking Tests]');
  await verifyJsonlWindowAndSelfHealingIndex();
  await verifyInitialOffloadMigratesAllChats();
  await verifyFailedInitialOffloadPreservesInlineHistory();
  await verifyJsonlDeltaAndTruncate();
  await verifyExternalBlobsGcAndFallback();
  await verifyMigrationHydrationAndUiChunking();
  await verifyLegacyStreamingAndPagedIndexUpgrade();
  await verifyHostAuthoritativeHydrationFailsClosed();
  await verifyMissingExternalBlobStopsHostHydration();
  await verifyFailedConversationFlushCanRetry();
  await verifyScaleWindowAndDeltaLatency();
}
