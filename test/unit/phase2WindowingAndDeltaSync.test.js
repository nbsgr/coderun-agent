// ==========================================
// PHASE 2 WINDOWING, DELTA SYNC & ZERO-DATALOSS TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as ur from 'url';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as wcm from '../../src/extension/manager/chats/windowConversationMessages.js';
import * as cds from '../../src/extension/manager/chats/conversationDeltaSync.js';
import * as hh from '../../src/extension/manager/chats/hydrateChatHistoryFromStorage.js';
import * as cm from '../../src/extension/context/session/compactionManager.js';
import * as pb from '../../src/extension/agents/prompt/promptBuilder.js';
import * as ps from '../../src/extension/manager/chats/preserveStoredConversations.js';
import * as wg from '../../src/extension/manager/agent/wireCompactionMarkerGuard.js';

function createTempStorageEnv(prefix) {
  var root = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'cr-p2-'));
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

function buildMultiTurnConversation(convId, turnCount) {
  var msgs = [];
  var seq = 0;
  for (var t = 1; t <= turnCount; t++) {
    seq += 1;
    msgs.push({
      role: 'user',
      kind: 'user',
      seq: seq,
      msgId: 'm_' + seq,
      content: 'Turn prompt #' + t,
      timestamp: 1700000000000 + seq * 100
    });
    var tcId = 'tc_turn_' + t;
    seq += 1;
    msgs.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq,
      msgId: 'm_' + seq,
      content: 'Turn answer #' + t,
      thinking: 'Reasoning trace for turn #' + t,
      thinkingKey: 'thinking',
      tool_calls: [{ id: tcId, type: 'function', function: { name: 'screenshotPage', arguments: '{}' } }],
      timestamp: 1700000000000 + seq * 100
    });
    seq += 1;
    msgs.push({
      role: 'tool',
      kind: 'tool',
      seq: seq,
      msgId: 'm_' + seq,
      tool_call_id: tcId,
      tool_name: 'screenshotPage',
      content: 'Tool output turn #' + t,
      media: { type: 'image', filePath: 'media/shot_' + t + '.png' },
      result: {
        success: true,
        content: 'Tool output turn #' + t,
        diffSnapshot: { filePath: 'src/f_' + t + '.js', patch: '@@ -1 +1 @@\n+x' }
      },
      timestamp: 1700000000000 + seq * 100
    });
  }
  return {
    id: convId,
    title: 'Large Multi-Turn Thread',
    createdAt: 1700000000000,
    updatedAt: 1700000000000 + seq * 100,
    schemaVersion: 4,
    _nextSeq: seq + 1,
    messages: msgs
  };
}

// Vector 119: Turn-boundary windowing and zero-duplicate backward pagination
async function verifyTurnBoundaryWindowingAndPagination() {
  var conv = buildMultiTurnConversation('conv_p2_win', 35); // 105 messages
  var win = wcm.windowConversationMessages(conv, { tailUserTurns: 20, minMessagesToWindow: 80 });

  assert.strictEqual(win.isWindowed, true, 'Conversation > 80 msgs & > 20 turns is windowed');
  assert.strictEqual(win.hasMoreOlder, true);
  assert.strictEqual(win.totalMessageCount, 105);
  assert.strictEqual(win.windowStartIndex, 45, 'Last 20 of 35 3-msg turns start at index 45 (Turn 16)');
  assert.strictEqual(win.windowStartSeq, 46);
  assert.strictEqual(win.messages.length, 60);
  assert.strictEqual(win.messages[0].role, 'user', 'Window always starts cleanly on a user turn boundary');

  // Walk backward in two pages of 10 and 20 turns
  var page1 = wcm.extractOlderConversationWindow(conv, { beforeSeq: win.windowStartSeq, maxTurns: 10 });
  assert.strictEqual(page1.hasMoreOlder, true);
  assert.strictEqual(page1.windowStartIndex, 15, 'Turns 6..15 cover indices 15..44');
  assert.strictEqual(page1.olderMessages.length, 30);
  assert.strictEqual(page1.olderMessages[0].role, 'user');

  var page2 = wcm.extractOlderConversationWindow(conv, { beforeSeq: page1.windowStartSeq, maxTurns: 10 });
  assert.strictEqual(page2.hasMoreOlder, false);
  assert.strictEqual(page2.windowStartIndex, 0);
  assert.strictEqual(page2.olderMessages.length, 15);

  var reconstructed = page2.olderMessages.concat(page1.olderMessages, win.messages);
  assert.strictEqual(reconstructed.length, conv.messages.length, 'Paged chunks + tail reconstruct exact message count');
  for (var i = 0; i < conv.messages.length; i++) {
    assert.strictEqual(reconstructed[i].seq, conv.messages[i].seq, 'Exact seq match at index ' + i);
  }

  // Single massive 1-turn conversation must NOT split mid-turn
  var oneTurnMsgs = [{ role: 'user', kind: 'user', seq: 1, content: 'Huge single turn' }];
  for (var k = 2; k <= 102; k++) {
    oneTurnMsgs.push({ role: k % 2 === 0 ? 'assistant' : 'tool', kind: k % 2 === 0 ? 'assistant' : 'tool', seq: k, content: 'step ' + k });
  }
  var oneTurnWin = wcm.windowConversationMessages({ id: 'one_turn', messages: oneTurnMsgs }, { tailUserTurns: 20, minMessagesToWindow: 80 });
  assert.strictEqual(oneTurnWin.isWindowed, false, 'Single turn is never cut mid-turn');
  assert.strictEqual(oneTurnWin.messages.length, 102);

  console.log('  [PASS] Phase 2 turn-boundary windowing & zero-duplicate pagination verified.');
}

// Vector 120: Prefix-truncation attack protection prevents accidental overwrite of earlier turns
async function verifyPrefixTruncationProtection() {
  var env = createTempStorageEnv('cr-p2-prefix-');
  try {
    var conv = buildMultiTurnConversation('conv_p2_guard', 35); // 105 msgs
    await csa.saveStoredConversationsUnified(env.ctx, [conv], { thresholdBytes: 100 });

    var windowedTail = wcm.windowConversationMessages(conv, { tailUserTurns: 20, minMessagesToWindow: 80 });
    var maliciousPartial = Object.assign({}, windowedTail, {
      messages: windowedTail.messages.concat([{ role: 'user', kind: 'user', seq: 106, msgId: 'm_106', content: 'Turn 36 appended' }])
    });

    await csv.saveConversations({ partialConversations: [maliciousPartial] }, env.ctx);
    var savedAfter = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p2_guard');

    assert.strictEqual(savedAfter.messages.length, 106, 'Earlier prefix [0..44] preserved cleanly when windowed tail saved');
    assert.strictEqual(savedAfter.messages[0].content, 'Turn prompt #1');
    assert.strictEqual(savedAfter.messages[105].content, 'Turn 36 appended');
    assert.strictEqual(savedAfter.isWindowed, undefined, 'Runtime window metadata stripped from disk storage');
    assert.strictEqual(savedAfter.windowStartIndex, undefined);

    console.log('  [PASS] Phase 2 prefix-truncation overwrite guard verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 121: Host-authoritative delta sync, concurrency serialization, idempotency & truncateFromSeq
async function verifyHostDeltaSyncAndTruncate() {
  var env = createTempStorageEnv('cr-p2-delta-');
  try {
    var conv = buildMultiTurnConversation('conv_p2_delta', 35); // 105 msgs
    await csa.saveStoredConversationsUnified(env.ctx, [conv], { thresholdBytes: 100 });

    var appendDelta = {
      conversationId: 'conv_p2_delta',
      delta: {
        title: 'Updated Thread Title',
        upsertMessages: [
          { role: 'user', msgId: 'uim_u36', content: 'Turn 36 question' },
          { role: 'assistant', msgId: 'uim_a36', content: 'Turn 36 reply', thinking: 'Deep thought 36' },
          { role: 'tool', msgId: 'uim_t36', tool_call_id: 'tc_36', tool_name: 'read_file', content: 'Tool: read_file\nSuccess: true\nContent:abc', result: { success: true, content: 'abc', result: 'abc', message: 'abc' } }
        ]
      }
    };

    var ack1 = await csv.saveConversationDeltaOnHost(appendDelta, env.webview, env.ctx);
    assert.strictEqual(ack1.ok, true);
    assert.strictEqual(ack1.totalMessageCount, 108);
    assert.strictEqual(ack1.seqAssigns.length, 3);
    assert.strictEqual(ack1.seqAssigns[0].seq, 106);
    var afterFirstDelta = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p2_delta');
    assert.strictEqual(afterFirstDelta.messages[107].result.result, undefined, 'Delta sync still writes clean v4 deduplicated tool payloads');

    // Replaying exact same delta must be strictly idempotent
    var ackReplay = await csv.saveConversationDeltaOnHost(appendDelta, env.webview, env.ctx);
    assert.strictEqual(ackReplay.totalMessageCount, 108, 'Duplicate delta replay does not duplicate messages');

    // Concurrent deltas serialized cleanly without losing either write
    var concRes = await Promise.all([
      csv.saveConversationDeltaOnHost({ conversationId: 'conv_p2_delta', delta: { upsertMessages: [{ role: 'user', msgId: 'uim_c1', content: 'Concurrent 1' }] } }, env.webview, env.ctx),
      csv.saveConversationDeltaOnHost({ conversationId: 'conv_p2_delta', delta: { upsertMessages: [{ role: 'assistant', msgId: 'uim_c2', content: 'Concurrent 2' }] } }, env.webview, env.ctx)
    ]);
    assert.ok(concRes[0].ok && concRes[1].ok);
    var afterConcurrent = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p2_delta');
    assert.strictEqual(afterConcurrent.messages.length, 110, 'Concurrent deltas preserved without read-modify-write race');

    // Explicit truncateFromSeq rewind removes seq >= 106 cleanly while keeping seq <= 105 and monotonic _nextSeq
    var truncRes = await csv.saveConversationDeltaOnHost({
      conversationId: 'conv_p2_delta',
      delta: {
        truncateFromSeq: 106,
        upsertMessages: [{ role: 'user', msgId: 'uim_regen', content: 'Regenerated Turn 36' }]
      }
    }, env.webview, env.ctx);
    assert.strictEqual(truncRes.ok, true);
    assert.strictEqual(truncRes.totalMessageCount, 106);
    var afterTruncate = await csa.loadSingleOffloadedConversation(env.ctx, 'conv_p2_delta');
    assert.strictEqual(afterTruncate.messages[105].content, 'Regenerated Turn 36');
    assert.ok(afterTruncate.messages[105].seq >= 106, 'Monotonic seq advances cleanly after rewind');

    // Verify loadAndSendOlderTurns rewrites media URIs and paginates properly
    env.posted.length = 0;
    var olderRes = await csv.loadAndSendOlderTurns({ conversationId: 'conv_p2_delta', beforeSeq: 46, maxTurns: 10 }, env.webview, env.ctx);
    assert.strictEqual(olderRes.ok, true);
    assert.strictEqual(olderRes.olderMessages.length, 30);
    assert.strictEqual(env.posted[0].type, 'olderTurnsLoaded');
    assert.ok(String(env.posted[0].olderMessages[2].media.filePath || '').indexOf('media/') === 0 || olderRes.olderMessages[2].media, 'Older media preserved cleanly');

    // Direct applyConversationDeltaToRecord pure test for rich tool preservation
    var preservedTest = cds.applyConversationDeltaToRecord(
      { id: 'c_preserve', schemaVersion: 4, _nextSeq: 3, messages: [{ role: 'user', kind: 'user', seq: 1, msgId: 'm_1', content: 'hi' }, { role: 'tool', kind: 'tool', seq: 2, msgId: 'm_2', tool_call_id: 'tc_x', tool_name: 'run_terminal', content: 'FULL LONG OUTPUT', result: { success: true, content: 'FULL LONG OUTPUT' } }] },
      { conversationId: 'c_preserve', upsertMessages: [{ role: 'tool', seq: 2, msgId: 'm_2', tool_call_id: 'tc_x', content: '✅ run_terminal completed successfully.' }] }
    );
    assert.strictEqual(preservedTest.conversation.messages[1].content, 'FULL LONG OUTPUT', 'Trimmed stub cannot overwrite rich stored tool output');

    // BUG-01..BUG-04 regressions: mid-window suffix preservation, empty result preservation, thoughtSignature parity & seq/msgId conflict rejection
    var fullSixStored = [];
    for (var sIdx = 1; sIdx <= 6; sIdx++) {
      fullSixStored.push({
        seq: sIdx,
        msgId: 'm_' + sIdx,
        role: sIdx % 2 ? 'user' : 'assistant',
        kind: sIdx % 2 ? 'user' : 'assistant',
        content: 'stored_' + sIdx
      });
    }
    var midWindowRes = ps.preserveStoredConversationToolData(
      [{ id: 'c_win_mid', messages: fullSixStored }],
      [{ id: 'c_win_mid', messages: [
        { seq: 3, msgId: 'm_3', role: 'user', content: 'edited_3' },
        { seq: 4, msgId: 'm_4', role: 'assistant', content: 'edited_4' }
      ] }]
    );
    assert.deepStrictEqual(
      midWindowRes[0].messages.map(function mapMidSeq(m) { return m.seq; }),
      [1, 2, 3, 4, 5, 6],
      'BUG-01: Mid-window partial save preserves both prefix [1,2] and trailing suffix [5,6]'
    );
    assert.strictEqual(midWindowRes[0].messages[2].content, 'stored_3', 'An unversioned window cannot edit a prompt');
    var edited = cds.applyConversationDeltaToRecord(midWindowRes[0], {
      baseRevision: 0, editMessageId: 'm_3', upsertMessages: [{ seq: 3, msgId: 'm_3', role: 'user', content: 'edited_3' }]
    });
    assert.strictEqual(edited.conversation.messages[2].content, 'edited_3');
    assert.deepStrictEqual(edited.conversation.messages[2].contentVersions, [{ revision: 0, content: 'stored_3' }]);

    var emptyResultRes = ps.preserveStoredConversationToolData(
      [{ id: 'c_res_keep', messages: [{ seq: 1, msgId: 'm_r1', role: 'tool', tool_call_id: 'tc_r1', content: 'full output', result: Object.freeze({ content: 'full output', success: true, exitCode: 0 }) }] }],
      [{ id: 'c_res_keep', messages: [{ seq: 1, msgId: 'm_r1', role: 'tool', tool_call_id: 'tc_r1', content: '', result: Object.freeze({ content: '' }) }] }]
    );
    assert.strictEqual(emptyResultRes[0].messages[0].result.content, 'full output', 'BUG-02: Empty incoming result.content does not overwrite stored result text');
    assert.strictEqual(emptyResultRes[0].messages[0].result.success, true, 'BUG-02: Stored result.success survives empty incoming result stub');
    assert.strictEqual(emptyResultRes[0].messages[0].result.exitCode, 0, 'BUG-02: Stored numeric exitCode 0 survives');

    var gemExisting = {
      role: 'assistant',
      msgId: 'a_gem',
      content: 'reading file',
      tool_calls: [{
        id: 'call_gem_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"a.js"}' },
        thoughtSignature: 'sig_gemini_abc',
        extra_content: { google: { thought_signature: 'sig_gemini_abc' } }
      }]
    };
    var gemIncomingSameLen = {
      role: 'assistant',
      msgId: 'a_gem',
      content: 'reading file',
      tool_calls: [{
        id: 'call_gem_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"a.js"}' }
      }]
    };
    var gemMerged = wg.mergePreservedAssistantMessage(gemExisting, gemIncomingSameLen, null, false);
    assert.strictEqual(gemMerged.tool_calls[0].thoughtSignature, 'sig_gemini_abc', 'BUG-03: Equal-length incoming tool_calls preserves thoughtSignature');
    assert.strictEqual(gemMerged.tool_calls[0].extra_content.google.thought_signature, 'sig_gemini_abc', 'BUG-03: Equal-length incoming tool_calls preserves extra_content');

    var conflictBase = {
      id: 'c_conflict_4',
      schemaVersion: 4,
      _nextSeq: 2,
      messages: [{ seq: 1, msgId: 'id1', role: 'user', kind: 'user', content: 'text1' }]
    };
    var conflictOut = cds.applyConversationDeltaToRecord(conflictBase, {
      conversationId: 'c_conflict_4',
      upsertMessages: [{ seq: 1, msgId: 'different', role: 'user', content: 'new' }]
    });
    assert.strictEqual(conflictOut.conversation.messages.length, 1, 'BUG-04: Conflicting seq+msgId upsert does not append duplicate');
    assert.strictEqual(conflictOut.conversation.messages[0].msgId, 'id1', 'BUG-04: Conflicting seq+msgId upsert preserves stored msgId');
    assert.strictEqual(conflictOut.conversation.messages[0].content, 'text1', 'BUG-04: Conflicting seq+msgId upsert preserves stored content');
    assert.ok(Array.isArray(conflictOut.conflicts) && conflictOut.conflicts.length === 1, 'BUG-04: Returns conflict descriptor');

    console.log('  [PASS] Phase 2 host-authoritative delta sync, concurrency & truncateFromSeq verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 123: Inline deltas from different chats must serialize their shared globalState update
async function verifyInlineDeltaSerializationAcrossChats() {
  var env = createTempStorageEnv('cr-p2-inline-concurrent-');
  try {
    var initialConversations = [
      { id: 'conv_p2_inline_a', title: 'Inline A', messages: [{ role: 'user', seq: 1, msgId: 'a_u1', content: 'A start' }] },
      { id: 'conv_p2_inline_b', title: 'Inline B', messages: [{ role: 'user', seq: 1, msgId: 'b_u1', content: 'B start' }] }
    ];
    await csa.saveStoredConversationsUnified(env.ctx, initialConversations, { thresholdBytes: 1048576 });

    var originalUpdate = env.ctx.globalState.update;
    env.ctx.globalState.update = async function delayedConversationUpdate(key, value) {
      if (key === 'coderun_conversations') {
        await new Promise(function waitForGlobalState(resolve) {
          setTimeout(resolve, 10);
        });
      }
      await originalUpdate(key, value);
    };

    var results = await Promise.all([
      csv.saveConversationDeltaOnHost({
        conversationId: 'conv_p2_inline_a',
        delta: { upsertMessages: [{ role: 'assistant', msgId: 'a_a2', content: 'A update' }] }
      }, env.webview, env.ctx),
      csv.saveConversationDeltaOnHost({
        conversationId: 'conv_p2_inline_b',
        delta: { upsertMessages: [{ role: 'assistant', msgId: 'b_a2', content: 'B update' }] }
      }, env.webview, env.ctx)
    ]);

    assert.ok(results[0].ok && results[1].ok);
    var stored = JSON.parse(await csa.loadStoredConversationsUnified(env.ctx));
    var storedA = stored.find(function findChatA(conv) { return conv.id === 'conv_p2_inline_a'; });
    var storedB = stored.find(function findChatB(conv) { return conv.id === 'conv_p2_inline_b'; });
    assert.strictEqual(storedA.messages[1].content, 'A update');
    assert.strictEqual(storedB.messages[1].content, 'B update');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Vector 122: Host hydration window merge, compactedUpToSeq immunity & UI wiring checks
async function verifyWindowHydrationAndSeqCheckpoints() {
  var env = createTempStorageEnv('cr-p2-hyd-');
  try {
    var conv = buildMultiTurnConversation('conv_p2_hyd', 35); // 105 msgs
    await csa.saveStoredConversationsUnified(env.ctx, [conv], { thresholdBytes: 100 });

    // Simulate Webview sending only last 20 turns (indices 45..104) as history on startChat
    var windowedHistory = conv.messages.slice(45).map(function stripRichFields(m) {
      return Object.assign({}, m);
    });
    var hydrated = await hh.hydrateHistoryFromStorageAsync(env.ctx, 'conv_p2_hyd', windowedHistory);
    assert.strictEqual(hydrated.length, 105, 'Host hydration prepends all omitted older turns [0..44] before tail');
    assert.strictEqual(hydrated[0].content, 'Turn prompt #1');
    assert.strictEqual(hydrated[0].seq, 1);

    // Build seq-based compactCheckpoint at index 59 (seq 60)
    var cp = cm.buildCompactCheckpoint(conv.messages.slice(0, 60), 1, null);
    assert.strictEqual(cp.compactedUpTo, 59);
    assert.strictEqual(cp.compactedUpToSeq, 60, 'Checkpoint stamps exact compactedUpToSeq');

    // Resolving safe history start index inside a WINDOWED slice (array shifted by 45!) must still stop at seq 61 (array index 15)
    var tailSliceContainingCp = conv.messages.slice(45); // seqs 46..105 (index 0 = seq 46, index 14 = seq 60, index 15 = seq 61)
    var resolvedIdx = pb.resolveSafeHistoryStartIndex(tailSliceContainingCp, cp);
    assert.strictEqual(tailSliceContainingCp[resolvedIdx].seq, 61, 'compactedUpToSeq ignores window offset shift cleanly');

    // Legacy index-only checkpoint fallback still works when messages have no seq
    var unseqHistory = [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }, { role: 'user', content: 'C' }];
    assert.strictEqual(pb.resolveSafeHistoryStartIndex(unseqHistory, { compactedUpTo: 1 }), 2);

    // UI files statically contain required Phase 2 guards
    var here = path.dirname(ur.fileURLToPath(import.meta.url));
    var storeSrc = fs.readFileSync(path.resolve(here, '../../src/UI/manager/dashboard/conversationStore.js'), 'utf8');
    var loaderSrc = fs.readFileSync(path.resolve(here, '../../src/UI/manager/chats/chatHistoryLoader.js'), 'utf8');
    assert.ok(storeSrc.indexOf('saveConversationDelta') !== -1 && storeSrc.indexOf('isConversationWindowed') !== -1, 'UI conversationStore routes windowed saves via delta');
    assert.ok(loaderSrc.indexOf('cr-window-top-spacer') !== -1 && loaderSrc.indexOf('compactedUpToSeq') !== -1, 'UI loader renders sliding window spacers and seq checkpoints');

    console.log('  [PASS] Phase 2 windowed host hydration & compactedUpToSeq immunity verified.');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}

// Verify UI saveConversationMessageBatch keeps windowed prefix & prevents duplicate appends on tail-hydrated sync
async function verifyWindowedUiBatchMergeAndLockedJsonReads() {
  var prevWin = global.window;
  try {
    global.window = {
      CODERUN_IS_VSCODE: true,
      VSCODE_API: { postMessage: function noopPost() {} },
      CODERUN_STORAGE_BUDGET: { activeWindowMaxMessages: 60 }
    };
    var dsMod = await import('../../src/UI/manager/dashboard/dashboardState.js');
    var storeMod = await import('../../src/UI/manager/dashboard/conversationStore.js');

    dsMod.state.isVsCode = true;
    dsMod.state.selectedModel = 'gpt-6-luna';
    dsMod.state.selectedProvider = 'compatible:aigrants';
    dsMod.hooks.renderSidebar = function noopSidebar() {};

    var winConv = {
      id: 'conv_p2_tail_guard',
      isWindowed: true,
      hasMoreOlder: true,
      windowStartIndex: 9,
      windowStartSeq: 10,
      messages: [
        { role: 'user', kind: 'user', seq: 10, msgId: 'm10', content: 'Turn 10 prompt' },
        { role: 'assistant', kind: 'assistant', seq: 11, msgId: 'm11', content: 'Turn 11 answer' },
        { role: 'user', kind: 'user', seq: 12, msgId: 'm12', content: 'continue' }
      ]
    };
    dsMod.state.conversations = [winConv];

    // Simulate tail-hydrated host sync returning anchor seq=2 + post-checkpoint seq=12..13
    storeMod.saveConversationMessageBatch('conv_p2_tail_guard', [
      { role: 'user', kind: 'user', seq: 2, msgId: 'm2', content: 'Original prompt' },
      { role: 'user', kind: 'user', seq: 12, msgId: 'm12', content: 'continue' },
      { role: 'assistant', kind: 'assistant', seq: 13, msgId: 'm13', content: 'New reply after continue' }
    ]);

    assert.strictEqual(winConv.messages.length, 4, 'Tail-hydrated sync preserves earlier window messages [seq 10..11] and appends seq 13 once');
    assert.strictEqual(winConv.messages[0].seq, 10, 'Earlier UI window anchor seq=10 stays intact');
    assert.strictEqual(winConv.messages[3].content, 'New reply after continue', 'New trailing assistant reply merged cleanly');

    // Re-emitting the same compacted/tail slice must be idempotent (never duplicate Turn 11 or Turn 13)
    storeMod.saveConversationMessageBatch('conv_p2_tail_guard', [
      { role: 'assistant', kind: 'assistant', seq: 13, msgId: 'm13', content: 'New reply after continue' }
    ]);
    assert.strictEqual(winConv.messages.length, 4, 'Synthetic assistant-first slice does not duplicate trailing messages');

    // Concurrent write + read on legacy .json per-chat file must serialize cleanly without JSON parse corruption
    var lockEnv = createTempStorageEnv('cr-p2-lock-');
    try {
      var lockChatsDir = path.join(lockEnv.root, 'chats');
      fs.mkdirSync(lockChatsDir, { recursive: true });
      await csa.saveStoredConversationsUnified(lockEnv.ctx, [{
        id: 'conv_lock_race',
        title: 'Lock Race',
        schemaVersion: 4,
        updatedAt: 1000,
        messages: [
          { role: 'user', kind: 'user', seq: 1, content: 'Hi ' + 'x'.repeat(900) },
          { role: 'assistant', kind: 'assistant', seq: 2, content: 'Reply ' + 'y'.repeat(900) }
        ]
      }], { thresholdBytes: 100 });

      // Force legacy .json file alongside and race concurrent atomic write + window read
      var legacyConv = {
        id: 'conv_legacy_race',
        title: 'Legacy',
        schemaVersion: 4,
        updatedAt: 1000,
        messages: [
          { role: 'user', kind: 'user', seq: 1, content: 'Old ' + 'z'.repeat(900) },
          { role: 'assistant', kind: 'assistant', seq: 2, content: 'Ans ' + 'w'.repeat(900) }
        ]
      };
      await csa.saveConversationFileAtomic(lockChatsDir, legacyConv);
      var rwOps = [];
      for (var rwi = 0; rwi < 6; rwi++) {
        rwOps.push(csa.saveConversationFileAtomic(lockChatsDir, Object.assign({}, legacyConv, { revision: rwi, updatedAt: 2000 + rwi })));
        rwOps.push(csa.loadSingleOffloadedConversation(lockEnv.ctx, 'conv_legacy_race', { windowOnly: true }));
      }
      var rwRes = await Promise.all(rwOps);
      for (var ri = 0; ri < rwRes.length; ri++) {
        if (ri % 2 === 1) {
          assert.ok(rwRes[ri] && rwRes[ri].id === 'conv_legacy_race', 'Concurrent serialized legacy .json read never returns null or parse error');
        }
      }
    } finally {
      fs.rmSync(lockEnv.root, { recursive: true, force: true });
    }
    console.log('  [PASS] Phase 2 windowed UI merge & serialized .json read/write lock verified.');
  } finally {
    if (prevWin === undefined) delete global.window;
    else global.window = prevWin;
  }
}

export async function runPhase2WindowingAndDeltaSyncTests() {
  console.log('\n[Running Phase 2 Windowing, Delta Sync & Zero-Data-Loss Tests]');
  await verifyTurnBoundaryWindowingAndPagination();
  await verifyPrefixTruncationProtection();
  await verifyHostDeltaSyncAndTruncate();
  await verifyInlineDeltaSerializationAcrossChats();
  await verifyWindowHydrationAndSeqCheckpoints();
  await verifyWindowedUiBatchMergeAndLockedJsonReads();
}
