// ==========================================
// PHASE 4 REELS-STYLE SLIDING WINDOW & 150 MB BUDGET TESTS
// ==========================================

import * as at from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as pa from 'path';
import * as wm from '../../src/extension/manager/chats/windowConversationMessages.js';
import * as jcs from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as csv from '../../src/extension/manager/chats/conversationsService.js';
import * as sw from '../../src/UI/manager/chats/slidingWindowController.js';
import * as cb from '../../src/UI/manager/chats/chatBubbles.js';
import * as cv from '../../src/UI/manager/dashboard/conversationStore.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';

function createTempPhase4Env(prefix) {
  var root = fs.mkdtempSync(pathJoinSafe(os.tmpdir(), prefix || 'cr-p4-'));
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
      return {
        toString: function uriToString() {
          return 'vscode-webview://local/' + String(p).replace(/\\/g, '/');
        }
      };
    },
    postMessage: async function capturePost(msg) {
      posted.push(msg);
      return true;
    }
  };
  return { root: root, ctx: ctx, webview: webview, posted: posted, store: store };
}

function pathJoinSafe(baseDir, leafName) {
  return pa.join(baseDir, leafName);
}

function buildSingleTurnToolStepMessages(stepPairCount, payloadChars) {
  var msgs = [];
  var seqCounter = 1;
  var pad = payloadChars > 0 ? new Array(payloadChars + 1).join('x') : 'ok';

  // Single initial user prompt followed by many agent tool-call steps (like a 94-step agent run)
  msgs.push({
    role: 'user',
    msgId: 'u_root',
    seq: seqCounter++,
    content: 'Demonstrate all tools sequentially.'
  });

  for (var i = 0; i < stepPairCount; i++) {
    var callId = 'call_step_' + i;
    msgs.push({
      role: 'assistant',
      msgId: 'a_step_' + i,
      seq: seqCounter++,
      content: 'Running step ' + i,
      tool_calls: [{ id: callId, type: 'function', function: { name: 'demoTool', arguments: '{"step":' + i + '}' } }]
    });
    msgs.push({
      role: 'tool',
      msgId: 't_step_' + i,
      seq: seqCounter++,
      tool_call_id: callId,
      tool_name: 'demoTool',
      content: 'Tool output ' + i + ' ' + pad
    });
  }

  msgs.push({
    role: 'assistant',
    msgId: 'a_final',
    seq: seqCounter++,
    content: 'All steps finished cleanly.'
  });

  return msgs;
}

function assertNoOrphanToolStart(messages, label) {
  if (!Array.isArray(messages) || messages.length === 0) return;
  at.notStrictEqual(messages[0].role, 'tool', (label || 'Slice') + ' must never start on a dangling role=tool message');
}

export async function runPhase4SlidingWindowTests() {
  var prevIsVsCode = ds.state.isVsCode;
  var prevConvs = ds.state.conversations;
  var prevActiveId = ds.state.activeConversationId;
  var prevStreamingMap = ds.state.streamingConversationIds;
  var env = createTempPhase4Env('cr-p4-');

  try {
    // Test 1: Direct Load <= 4 MB / <= 60 steps vs Auto-Windowing for Single-Turn 94-step Chats
    console.log('--- TEST P4.1: Direct Load <=4MB/<=60 vs Single-Turn 94-Step Auto-Windowing ---');
    var smallChatMsgs = buildSingleTurnToolStepMessages(21, 32); // 1 + 42 + 1 = 44 messages, << 4 MB
    var smallConv = { id: 'p4_small', title: 'Small Chat', messages: smallChatMsgs };
    var smallWin = wm.windowConversationMessages(smallConv, {
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304,
      tailSteps: 36
    });
    at.strictEqual(smallWin.isWindowed, false, '44-message <4MB chat loads directly without windowing');
    at.strictEqual(smallWin.hasMoreOlder, false);
    at.strictEqual(smallWin.hasMoreNewer, false);
    at.strictEqual(smallWin.messages.length, smallChatMsgs.length);

    var large94Msgs = buildSingleTurnToolStepMessages(46, 80); // 1 + 92 + 1 = 94 messages in 1 user turn!
    var large94Conv = { id: 'p4_94', title: '94 Step Single Turn', messages: large94Msgs };
    var win94 = wm.windowConversationMessages(large94Conv, {
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304,
      tailSteps: 36
    });
    at.strictEqual(win94.isWindowed, true, '94-step single-turn chat must auto-window even with only 1 user message');
    at.strictEqual(win94.hasMoreOlder, true);
    at.strictEqual(win94.hasMoreNewer, false);
    at.ok(win94.messages.length <= 37 && win94.messages.length >= 34, 'Tail step window aligns near 36 steps on step boundary');
    at.strictEqual(win94.windowEndIndex, large94Msgs.length - 1);
    at.strictEqual(win94.windowEndSeq, large94Msgs[large94Msgs.length - 1].seq);
    assertNoOrphanToolStart(win94.messages, 'Single-turn 94-step tail');

    // Byte-size threshold test: <= 60 messages but > 4 MB forces windowing under 4 MB direct cap
    var heavyLowCountMsgs = buildSingleTurnToolStepMessages(6, 750000); // 14 messages, ~4.5 MB raw payload
    var heavyLowWin = wm.windowConversationMessages({ id: 'p4_heavy', messages: heavyLowCountMsgs }, {
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304,
      tailSteps: 36
    });
    at.strictEqual(heavyLowWin.isWindowed, true, 'Chats exceeding 4 MB raw bytes must auto-window even under 60 messages');
    assertNoOrphanToolStart(heavyLowWin.messages, 'Byte-budget tail');

    // Legacy Phase 2/3 contract check: turn-only mode when allowStepSlice/tailSteps are omitted
    var legacyTurnWin = wm.windowConversationMessages(large94Conv, { tailUserTurns: 20, minMessagesToWindow: 80 });
    at.strictEqual(legacyTurnWin.isWindowed, false, 'Legacy turn-only mode keeps single-turn chat unwindowed for Phase 2 compatibility');
    console.log('Phase 4 Step-vs-Byte Windowing Passed.');

    // Test 2: Bidirectional JSONL Scroll Paging & Jump-To-Latest Parity
    console.log('--- TEST P4.2: Bidirectional JSONL Window Paging & Jump-To-Latest ---');
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var jConv = {
      id: 'p4_jsonl_94',
      title: 'Bidirectional Scroll Chat',
      createdAt: 1000,
      updatedAt: 2000,
      schemaVersion: 5,
      storageFormat: 'jsonl_v1',
      messages: large94Msgs
    };
    await jcs.writeFullJsonlConversation(chatsDir, jConv);

    var jInitRes = await jcs.readJsonlWindow(chatsDir, jConv.id, {
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304,
      tailSteps: 36
    });
    var jInit = jInitRes.conversation;
    at.strictEqual(jInit.isWindowed, true);
    at.strictEqual(jInit.hasMoreOlder, true);
    at.strictEqual(jInit.hasMoreNewer, false);
    assertNoOrphanToolStart(jInit.messages, 'JSONL initial tail');

    var olderHop = await jcs.extractOlderJsonlWindow(chatsDir, jConv.id, {
      beforeSeq: jInit.windowStartSeq,
      beforeIndex: jInit.windowStartIndex,
      maxSteps: 18,
      allowStepSlice: true
    });
    at.ok(olderHop.olderMessages.length > 0 && olderHop.olderMessages.length <= 20);
    at.strictEqual(olderHop.hasMoreOlder, true);
    assertNoOrphanToolStart(olderHop.olderMessages, 'JSONL older hop');

    // Stitch older + initial tail and verify contiguous sequence numbers with zero gaps/dupes
    var stitchedMid = olderHop.olderMessages.concat(jInit.messages);
    for (var si = 1; si < stitchedMid.length; si++) {
      at.strictEqual(stitchedMid[si].seq, stitchedMid[si - 1].seq + 1, 'JSONL older+tail stitch must be strictly contiguous');
    }

    // Request newer turns starting from olderHop's endSeq
    var newerHop = await jcs.extractNewerJsonlWindow(chatsDir, jConv.id, {
      afterSeq: olderHop.olderMessages[olderHop.olderMessages.length - 1].seq,
      maxSteps: 18,
      maxBytes: 2500000
    });
    at.ok(newerHop.newerMessages.length > 0 && newerHop.newerMessages.length <= 20);
    at.strictEqual(newerHop.hasMoreNewer, true);
    assertNoOrphanToolStart(newerHop.newerMessages, 'JSONL newer hop');

    // Jump back to latest live tail
    var jumpTail = await jcs.extractNewerJsonlWindow(chatsDir, jConv.id, {
      jumpToLatest: true,
      tailSteps: 36,
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304
    });
    at.strictEqual(jumpTail.jumpToLatest, true);
    at.strictEqual(jumpTail.hasMoreNewer, false);
    at.strictEqual(jumpTail.windowEndSeq, large94Msgs[large94Msgs.length - 1].seq);
    assertNoOrphanToolStart(jumpTail.newerMessages, 'JSONL jumpToLatest tail');

    // Non-monotonic interleaved seq regression check (e.g. legacy idx[0].seq=200 > windowStartSeq=65)
    var mixedSeqMsgs = buildSingleTurnToolStepMessages(46, 40);
    mixedSeqMsgs[0] = Object.assign({}, mixedSeqMsgs[0], { seq: 500, msgId: 'u_reseq_500' });
    mixedSeqMsgs[2] = Object.assign({}, mixedSeqMsgs[2], { seq: 501, msgId: 't_reseq_501' });
    var mixedConv = {
      id: 'p4_mixed_seq',
      title: 'Interleaved Seq Chat',
      createdAt: 1000,
      updatedAt: 2000,
      schemaVersion: 5,
      storageFormat: 'jsonl_v1',
      messages: mixedSeqMsgs
    };
    await jcs.writeFullJsonlConversation(chatsDir, mixedConv);
    var mInit = (await jcs.readJsonlWindow(chatsDir, mixedConv.id, {
      allowStepSlice: true,
      minMessagesToWindow: 60,
      maxDirectBytes: 4194304,
      tailSteps: 36
    })).conversation;
    var mOlder = await jcs.extractOlderJsonlWindow(chatsDir, mixedConv.id, {
      beforeSeq: mInit.windowStartSeq,
      windowStartIndex: mInit.windowStartIndex,
      maxSteps: 18,
      allowStepSlice: true
    });
    at.ok(mOlder.olderMessages.length >= 16, 'Interleaved high prefix seq must NEVER match idx=0 and return 0 older messages');
    at.strictEqual(mOlder.hasMoreOlder, true);
    var mOlderMem = wm.extractOlderConversationWindow(mixedConv, {
      beforeSeq: mInit.windowStartSeq,
      windowStartIndex: mInit.windowStartIndex,
      maxSteps: 18,
      allowStepSlice: true
    });
    at.strictEqual(mOlderMem.olderMessages.length, mOlder.olderMessages.length, 'In-memory older extractor matches JSONL older extractor on interleaved seqs');
    var mNewer = await jcs.extractNewerJsonlWindow(chatsDir, mixedConv.id, {
      afterSeq: mOlder.olderMessages[mOlder.olderMessages.length - 1].seq,
      windowEndIndex: mInit.windowStartIndex - 1,
      maxSteps: 18
    });
    at.ok(mNewer.newerMessages.length >= 16, 'Interleaved high prefix seq must NEVER break newer window anchor');
    console.log('Phase 4 Bidirectional JSONL Paging Passed.');

    // Test 3: Pure UI Sliding Window Controller (Chunking, 8MB/60-Step Eviction, Scroll Direction)
    console.log('--- TEST P4.3: Pure UI Chunk Partitioning, Eviction & Scroll Evaluator ---');
    var chunks = sw.partitionMessagesIntoWindowChunks(win94.messages, 18);
    at.ok(chunks.length >= 2, '36 messages partition into >=2 sliding chunks');
    for (var ci = 0; ci < chunks.length; ci++) {
      assertNoOrphanToolStart(chunks[ci].messages, 'Chunk ' + ci);
    }

    var fake80Msgs = buildSingleTurnToolStepMessages(39, 64); // 80 messages > 60 ceiling
    var fakeChunks = sw.partitionMessagesIntoWindowChunks(fake80Msgs, 18);
    var fakeDescs = [];
    for (var fi = 0; fi < fakeChunks.length; fi++) {
      fakeDescs.push({
        el: { offsetHeight: 400 },
        count: fakeChunks[fi].messages.length,
        bytes: fakeChunks[fi].bytes,
        startSeq: fakeChunks[fi].startSeq,
        endSeq: fakeChunks[fi].endSeq
      });
    }

    var evictBottomPlan = sw.planWindowEviction({
      messages: fake80Msgs,
      chunks: fakeDescs,
      evictFrom: 'bottom',
      maxMessages: 60,
      targetMessages: 42,
      isStreaming: false
    });
    at.ok(evictBottomPlan.evicted.length >= 1, 'Exceeding 60 steps on prepend must evict oldest tail chunks');
    at.ok(evictBottomPlan.remainingMessages.length <= 48, 'Steady target after eviction trims toward ~42 steps');
    at.strictEqual(evictBottomPlan.remainingMessages[0].seq, fake80Msgs[0].seq);

    // Must never evict while streaming or if tail contains uncommitted seq === 0
    var uncommittedTail = fake80Msgs.slice();
    uncommittedTail[uncommittedTail.length - 1] = Object.assign({}, uncommittedTail[uncommittedTail.length - 1], { seq: 0 });
    var streamingBlockedPlan = sw.planWindowEviction({
      messages: fake80Msgs,
      chunks: fakeDescs,
      evictFrom: 'bottom',
      maxMessages: 60,
      targetMessages: 42,
      isStreaming: true
    });
    at.strictEqual(streamingBlockedPlan.evicted.length, 0, 'Eviction blocked during active streaming');

    var uncommittedDescs = fakeDescs.slice();
    uncommittedDescs[uncommittedDescs.length - 1] = Object.assign({}, uncommittedDescs[uncommittedDescs.length - 1], { endSeq: 0 });
    var uncommittedPlan = sw.planWindowEviction({
      messages: uncommittedTail,
      chunks: uncommittedDescs,
      evictFrom: 'bottom',
      maxMessages: 60,
      targetMessages: 42,
      isStreaming: false
    });
    at.strictEqual(uncommittedPlan.evicted.length, 0, 'Must never evict uncommitted seq=0 messages');

    at.strictEqual(
      sw.evaluateSlidingWindowScrollAction(
        { scrollTop: 120, scrollHeight: 5000, clientHeight: 600 },
        { hasMoreOlder: true, hasMoreNewer: true },
        { pendingOlder: false, pendingNewer: false }
      ),
      'older',
      'Scroll near top triggers automatic older slice load'
    );
    at.strictEqual(
      sw.evaluateSlidingWindowScrollAction(
        { scrollTop: 4150, scrollHeight: 5000, clientHeight: 600 },
        { hasMoreOlder: true, hasMoreNewer: true },
        { pendingOlder: false, pendingNewer: false }
      ),
      'newer',
      'Scroll near bottom triggers automatic newer slice load'
    );
    at.strictEqual(
      sw.evaluateSlidingWindowScrollAction(
        { scrollTop: 2200, scrollHeight: 5000, clientHeight: 600 },
        { hasMoreOlder: true, hasMoreNewer: true },
        { pendingOlder: false, pendingNewer: false }
      ),
      null,
      'Scroll in middle viewport performs zero network/IPC loads'
    );

    // Multi-turn chunking must keep user prompts paired with their assistant replies (no orphan assistant start under spacer)
    var multiTurnMsgs = [];
    for (var mti = 0; mti < 12; mti++) {
      multiTurnMsgs.push({ role: 'user', seq: (mti * 3) + 1, content: 'User turn #' + mti });
      multiTurnMsgs.push({ role: 'assistant', seq: (mti * 3) + 2, content: 'Thinking/tool', tool_calls: [{ id: 'tc_' + mti, function: { name: 'list_directory', arguments: '{}' } }] });
      multiTurnMsgs.push({ role: 'tool', seq: (mti * 3) + 3, tool_call_id: 'tc_' + mti, content: 'ok' });
    }
    var multiChunks = sw.partitionMessagesIntoWindowChunks(multiTurnMsgs, 4);
    at.ok(multiChunks.length >= 2, 'Multi-turn conversation splits across chunks cleanly');
    for (var mci = 0; mci < multiChunks.length; mci++) {
      at.strictEqual(multiChunks[mci].messages[0].role, 'user', 'Chunk #' + mci + ' starts cleanly on a user turn');
    }

    // Stale empty top spacer must reset to 0px when !conv.hasMoreOlder so top viewport never stays blank
    var staleSpacerEl = { style: { height: '2400px' } };
    var staleMsgList = {
      _programmaticScroll: false,
      scrollTop: 0,
      scrollHeight: 2600,
      clientHeight: 600,
      querySelector: function findSpacer(sel) {
        return sel === '.cr-window-top-spacer' ? staleSpacerEl : null;
      }
    };
    var staleChatCtx = {
      msgList: staleMsgList,
      conversation: { id: 'c_stale', hasMoreOlder: false, hasMoreNewer: false, isWindowed: true },
      _slidingWin: { topSpacers: [{ count: 10, heightPx: 2400 }], bottomSpacers: [], topSpacerHeightPx: 2400, bottomSpacerHeightPx: 0, pendingOlder: false, pendingNewer: false, scrollRAF: null }
    };
    sw.handleSlidingWindowScroll(staleChatCtx);
    at.strictEqual(staleChatCtx._slidingWin.topSpacerHeightPx, 0, 'Stale topSpacerHeightPx resets to 0 when no older messages remain');
    at.strictEqual(staleSpacerEl.style.height, '0px', 'Stale .cr-window-top-spacer DOM height resets to 0px');

    // Consecutive bot chunks merge visually without duplicate avatars, and findTrailingBotBody reuses last chunk's body
    // Build a minimal classList node so this test exercises chunk traversal without a browser DOM.
    function makeClassEl(clsList, kids) {
      var set = new Set(clsList || []);
      // Check whether the fake node contains a requested CSS class.
      function hasCls(c) { return set.has(c); }
      // Add a class to the fake node's private set.
      function addCls(c) { set.add(c); }
      // Remove a class from the fake node's private set.
      function remCls(c) { set.delete(c); }
      // Locate the fake bot body among the row's direct children.
      function findChild(sel) {
        if (sel === '.cr-bot-body') {
          for (var qi = 0; qi < el.children.length; qi++) {
            if (el.children[qi] && el.children[qi].classList && el.children[qi].classList.contains('cr-bot-body')) {
              return el.children[qi];
            }
          }
        }
        return null;
      }
      var el = {
        children: kids || [],
        classList: {
          contains: hasCls,
          add: addCls,
          remove: remCls
        },
        querySelector: findChild
      };
      return el;
    }
    var bBody1 = makeClassEl(['cr-bot-body']);
    var bBody2 = makeClassEl(['cr-bot-body']);
    var bBody3 = makeClassEl(['cr-bot-body']);
    var rowUser = makeClassEl(['cr-row', 'cr-row--user']);
    var rowBot1 = makeClassEl(['cr-row', 'cr-row--bot'], [bBody1]);
    var rowBot2 = makeClassEl(['cr-row', 'cr-row--bot'], [bBody2]);
    var rowBot3 = makeClassEl(['cr-row', 'cr-row--bot'], [bBody3]);
    var mockChunkA = makeClassEl(['cr-window-chunk'], [rowUser, rowBot1]);
    var mockChunkB = makeClassEl(['cr-window-chunk'], [rowBot2]);
    var mockChunkC = makeClassEl(['cr-window-chunk'], [rowBot3]);
    var mockBotSpacer = makeClassEl(['cr-window-bottom-spacer']);
    var mockList = makeClassEl(['cr-msg-list'], [mockChunkA, mockChunkB, mockChunkC, mockBotSpacer]);

    var contMarked = cb.syncContinuationBotRows(mockList);
    at.strictEqual(contMarked, 2, 'Two continuation bot chunks marked cr-row--bot-cont');
    at.strictEqual(rowBot1.classList.contains('cr-row--bot-cont'), false, 'First bot row keeps avatar');
    at.strictEqual(rowBot2.classList.contains('cr-row--bot-cont'), true, 'Chunk 2 continuation hides duplicate avatar');
    at.strictEqual(rowBot3.classList.contains('cr-row--bot-cont'), true, 'Chunk 3 continuation hides duplicate avatar');
    at.strictEqual(rowBot1.classList.contains('cr-row--bot-cont-next'), true, 'First bot body joins to its following chunk');
    at.strictEqual(rowBot2.classList.contains('cr-row--bot-cont-next'), true, 'Intermediate bot body joins to its following chunk');
    at.strictEqual(rowBot3.classList.contains('cr-row--bot-cont-next'), false, 'Final bot body keeps its rounded lower edge');
    at.strictEqual(cb.findTrailingBotBody(mockList), bBody3, 'findTrailingBotBody unwraps trailing chunk past bottom spacer');

    console.log('Phase 4 Pure UI Sliding Window Logic Passed.');

    // Test 4: Host conversationsService Bidirectional IPC & Budget Attachment
    console.log('--- TEST P4.4: Host conversationsService Bidirectional IPC ---');
    await csa.saveStoredConversationsUnified(env.ctx, JSON.stringify([jConv]), 100);
    env.posted.length = 0;
    await csv.requestConversations(env.webview, env.ctx);
    var loadMsg = env.posted.find(function isLoadMsg(m) { return m && m.type === 'loadConversations'; });
    at.ok(loadMsg && loadMsg.storageBudget, 'loadConversations includes storageBudget metadata');
    at.strictEqual(loadMsg.storageBudget.directLoadMaxBytes, 4194304);

    env.posted.length = 0;
    await csv.loadAndSendSingleConversation(env.webview, env.ctx, jConv.id);
    var singleMsg = env.posted.find(function isSingle(m) { return m && m.type === 'singleConversationLoaded'; });
    at.ok(singleMsg && singleMsg.conversation && singleMsg.conversation.isWindowed === true);
    at.strictEqual(singleMsg.conversation.hasMoreOlder, true);
    at.strictEqual(singleMsg.conversation.hasMoreNewer, false);

    env.posted.length = 0;
    await csv.loadAndSendOlderTurns({
      conversationId: jConv.id,
      requestId: 'older-jsonl',
      beforeSeq: singleMsg.conversation.windowStartSeq,
      windowStartIndex: singleMsg.conversation.windowStartIndex,
      maxSteps: 18,
      allowStepSlice: true
    }, env.webview, env.ctx);
    var olderLoadedMsg = env.posted.find(function isOlder(m) { return m && m.type === 'olderTurnsLoaded'; });
    at.strictEqual(olderLoadedMsg.requestId, 'older-jsonl');
    at.strictEqual(olderLoadedMsg.revision, Number(singleMsg.conversation.revision) || 0);
    at.ok(olderLoadedMsg && Array.isArray(olderLoadedMsg.olderMessages) && olderLoadedMsg.olderMessages.length > 0);

    env.posted.length = 0;
    await csv.loadAndSendNewerTurns({
      conversationId: jConv.id,
      afterSeq: olderLoadedMsg.olderMessages[olderLoadedMsg.olderMessages.length - 1].seq,
      maxSteps: 18
    }, env.webview, env.ctx);
    var newerLoadedMsg = env.posted.find(function isNewer(m) { return m && m.type === 'newerTurnsLoaded'; });
    at.ok(newerLoadedMsg && Array.isArray(newerLoadedMsg.newerMessages) && newerLoadedMsg.newerMessages.length > 0);
    at.strictEqual(newerLoadedMsg.hasMoreNewer, true);

    env.posted.length = 0;
    await csv.loadAndSendNewerTurns({
      conversationId: jConv.id,
      requestId: 'tail-jsonl',
      jumpToLatest: true
    }, env.webview, env.ctx);
    var jumpLoadedMsg = env.posted.find(function isJump(m) { return m && m.type === 'newerTurnsLoaded' && m.jumpToLatest; });
    at.strictEqual(jumpLoadedMsg.requestId, 'tail-jsonl');
    at.strictEqual(jumpLoadedMsg.revision, Number(singleMsg.conversation.revision) || 0);
    at.ok(jumpLoadedMsg && jumpLoadedMsg.hasMoreNewer === false);
    console.log('Phase 4 Host IPC Service Passed.');

    // Test 5: Webview Inactive Conversation LRU Cache Cap (<= 2 inactive & <= 10 MB)
    console.log('--- TEST P4.5: Webview Inactive Chat LRU Cache Cap ---');
    ds.state.isVsCode = true;
    ds.state.activeConversationId = 'chat_active';
    ds.state.streamingConversationIds = { chat_streaming: true };
    ds.state.conversations = [
      { id: 'chat_active', updatedAt: 5000, messages: [{ role: 'user', content: 'Active thread' }] },
      { id: 'chat_streaming', updatedAt: 4000, messages: [{ role: 'user', content: 'Streaming thread' }] },
      { id: 'chat_old_1', updatedAt: 1000, messages: [{ role: 'user', content: 'Oldest chat' }] },
      { id: 'chat_old_2', updatedAt: 2000, messages: [{ role: 'user', content: 'Second oldest chat' }] },
      { id: 'chat_recent_1', updatedAt: 3000, messages: [{ role: 'user', content: 'Recent inactive 1' }] },
      { id: 'chat_recent_2', updatedAt: 3500, messages: [{ role: 'user', content: 'Recent inactive 2' }] }
    ];

    var evictedCount = cv.enforceInactiveConversationCacheCap('chat_active');
    at.strictEqual(evictedCount, 2, '4 non-streaming inactive chats trim oldest 2 back to summary stubs');
    at.strictEqual(ds.state.conversations[0].isSummaryOnly, undefined, 'Active chat remains hydrated');
    at.strictEqual(ds.state.conversations[1].isSummaryOnly, undefined, 'Streaming chat remains protected from eviction');
    at.strictEqual(ds.state.conversations[2].isSummaryOnly, true, 'Oldest inactive chat evicted to summary stub');
    at.strictEqual(ds.state.conversations[2].messages, undefined, 'Evicted summary stub releases messages array');
    at.strictEqual(ds.state.conversations[3].isSummaryOnly, true, 'Second oldest inactive chat evicted to summary stub');
    at.notStrictEqual(ds.state.conversations[4].isSummaryOnly, true, '2 newest inactive chats remain warm in LRU cache');
    at.notStrictEqual(ds.state.conversations[5].isSummaryOnly, true);
    console.log('Phase 4 Inactive Cache LRU Cap Passed.');
  } finally {
    ds.state.isVsCode = prevIsVsCode;
    ds.state.conversations = prevConvs;
    ds.state.activeConversationId = prevActiveId;
    ds.state.streamingConversationIds = prevStreamingMap;
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}
