// ==========================================
// PHASE 5 LONG-RUNNING AGENTIC CONTEXT & O(ACTIVE) HYDRATION TESTS
// ==========================================

import * as at from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as pa from 'path';
import * as bw from '../../src/extension/context/compaction/engine/buildWireMessages.js';
import * as rmb from '../../src/extension/context/compaction/budget/resolveModelBudget.js';
import * as pct from '../../src/extension/providers/capabilities/providerCapsTable.js';
import * as jcs from '../../src/extension/repository/chats/jsonlChatStore.js';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as ccs from '../../src/extension/repository/chats/compactionCheckpointStore.js';
import * as hh from '../../src/extension/manager/chats/hydrateChatHistoryFromStorage.js';
import * as uh from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as car from '../../src/extension/manager/chats/chatAgentRunner.js';
import { recallToolResultTool } from '../../src/extension/tools/history/recallToolResult.js';

function createTempPhase5Env(prefix) {
  var root = fs.mkdtempSync(pa.join(os.tmpdir(), prefix || 'cr-p5-'));
  var store = Object.create(null);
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
  return { root: root, ctx: ctx, store: store };
}

function buildMultiTurnHistory(turnCount, stepsPerTurn, bigToolText) {
  var msgs = [];
  var seq = 1;
  for (var t = 0; t < turnCount; t++) {
    msgs.push({
      role: 'user',
      msgId: 'u_t_' + t,
      seq: seq++,
      content: 'Task turn ' + t + ': refactor module section ' + t + ' thoroughly and inspect outputs.'
    });
    for (var s = 0; s < stepsPerTurn; s++) {
      var callId = (t === 0 && s === 0) ? 'call_p5_early' : ('call_p5_' + t + '_' + s);
      var outBody = (t === 0 && s === 0 && bigToolText)
        ? bigToolText
        : ('Output batch turn=' + t + ' step=' + s + ' ' + new Array(320).join('z'));
      msgs.push({
        role: 'assistant',
        msgId: 'a_p5_' + t + '_' + s,
        seq: seq++,
        content: 'Checking turn ' + t + ' step ' + s,
        thinking: 'Detailed internal reasoning token stream for turn ' + t + ' step ' + s + ' ' + new Array(200).join('r'),
        tool_calls: [{ id: callId, type: 'function', function: { name: 'read_file', arguments: '{"path":"src/m_' + t + '_' + s + '.js"}' } }]
      });
      msgs.push({
        role: 'tool',
        msgId: 't_p5_' + t + '_' + s,
        seq: seq++,
        tool_call_id: callId,
        tool_name: 'read_file',
        content: outBody
      });
    }
    msgs.push({
      role: 'assistant',
      msgId: 'a_done_' + t,
      seq: seq++,
      content: 'Completed turn ' + t + ' cleanly.'
    });
  }
  return msgs;
}

function buildSingleTurnMarathonHistory(stepCount, startSeq) {
  var msgs = [];
  var seq = startSeq || 1;
  if (seq === 1) {
    msgs.push({
      role: 'user',
      msgId: 'u_marathon',
      seq: seq++,
      content: 'Execute full 180-step codebase verification marathon.'
    });
  }
  for (var i = 0; i < stepCount; i++) {
    var cid = 'call_mar_' + seq;
    msgs.push({
      role: 'assistant',
      msgId: 'a_mar_' + seq,
      seq: seq++,
      content: 'Marathon action ' + i,
      thinking: 'Marathon step thinking ' + i + ' ' + new Array(160).join('t'),
      tool_calls: [{ id: cid, type: 'function', function: { name: 'grep_search', arguments: '{"query":"target_' + i + '"}' } }]
    });
    msgs.push({
      role: 'tool',
      msgId: 't_mar_' + seq,
      seq: seq++,
      tool_call_id: cid,
      tool_name: 'grep_search',
      content: 'Found symbol match ' + i + ' ' + new Array(260).join('m')
    });
  }
  return msgs;
}

export async function runPhase5LongRunningContextTests() {
  var env = createTempPhase5Env('cr-p5-');

  try {
    // P5.1: Stage 4 Ledger Snapshot Parity (Full vs Tail-Hydrated)
    console.log('--- TEST P5.1: Stage 4 Ledger Snapshot Parity ---');
    var multiHist = buildMultiTurnHistory(6, 5, null); // ~96 messages across 6 user turns
    var tightBudget = rmb.resolveModelBudget({ window: 12000, modelName: 'test-model' });
    var caps = pct.resolveProviderCapabilities('openai', 'gpt-4o', null);
    var fullProj = bw.buildWireMessages(multiHist, null, tightBudget, { systemPromptText: 'SYS', fixedTaxTokens: 500 }, null, caps);

    at.ok(fullProj.nextRecord && fullProj.nextRecord.frontiers.foldSeq > 0, 'Tight budget folds earliest turns via Stage 4');
    at.ok(fullProj.nextRecord.ledgerSnapshot && fullProj.nextRecord.ledgerSnapshot.content.length > 0, 'Compaction persists ledgerSnapshot text');
    at.strictEqual(fullProj.nextRecord.ledgerSnapshot.upToSeq, fullProj.nextRecord.frontiers.foldSeq);

    var tailOnlyHist = multiHist.filter(function keepPostFold(m) {
      return m.seq > fullProj.nextRecord.ledgerSnapshot.upToSeq;
    });
    at.ok(tailOnlyHist.length < multiHist.length, 'Tail history strictly smaller than full history');

    var tailProj = bw.buildWireMessages(tailOnlyHist, fullProj.nextRecord, tightBudget, { systemPromptText: 'SYS', fixedTaxTokens: 500 }, null, caps);
    at.strictEqual(JSON.stringify(tailProj.wire), JSON.stringify(fullProj.wire), 'Tail-hydrated wire payload + Stage 4 ledger matches full-history wire byte-for-byte');
    console.log('Phase 5 Stage 4 Snapshot Parity Passed.');

    // P5.2: Single-Turn Marathon stepFoldSnapshot + Incremental Merge
    console.log('--- TEST P5.2: Single-Turn Marathon stepFoldSnapshot & Merge ---');
    var marathon180 = buildSingleTurnMarathonHistory(40, 1); // 81 messages in 1 user turn
    var marBudget = rmb.resolveModelBudget({ window: 10000, modelName: 'test-model' });
    var marProj1 = bw.buildWireMessages(marathon180, null, marBudget, { systemPromptText: 'SYS', fixedTaxTokens: 400 }, null, caps);

    at.ok(marProj1.nextRecord && marProj1.nextRecord.stepFoldSnapshot && marProj1.nextRecord.stepFoldSnapshot.upToSeq > 0, 'Single-turn marathon persists stepFoldSnapshot');
    var sf1 = marProj1.nextRecord.stepFoldSnapshot;
    at.strictEqual(sf1.turnStartSeq, 1);

    var marHydWin = hh.resolveHostHydrationWindow(marProj1.nextRecord, null, null);
    at.strictEqual(marHydWin.isTailHydrated, true);
    at.strictEqual(marHydWin.afterSeq, sf1.upToSeq);
    at.deepStrictEqual(marHydWin.includeSeqs, [1], 'Tail hydration includes opening user prompt seq=1 for single-turn anchor');

    // Simulate appending 25 more steps onto tail-hydrated marathon without loading seq 2..sf1.upToSeq
    var maxSeq1 = marathon180[marathon180.length - 1].seq;
    var extra25 = buildSingleTurnMarathonHistory(25, maxSeq1 + 1);
    var marTailHydrated = [marathon180[0]].concat(
      marathon180.filter(function keepPostStepFold(m) { return m.seq > sf1.upToSeq; }),
      extra25
    );
    var marProj2 = bw.buildWireMessages(marTailHydrated, marProj1.nextRecord, marBudget, { systemPromptText: 'SYS', fixedTaxTokens: 400 }, null, caps);
    at.ok(marProj2.nextRecord.stepFoldSnapshot.upToSeq > sf1.upToSeq, 'Incremental Stage 5 fold advances stepFoldSnapshot past first boundary');
    at.strictEqual(marProj2.nextRecord.stepFoldSnapshot.minSeq, sf1.minSeq, 'Merged stepFoldSnapshot preserves earliest folded seq boundary');
    var anchorUserWire = marProj2.wire.find(function isUserWire(m) { return m && m.role === 'user'; });
    at.strictEqual(anchorUserWire.content, marathon180[0].content);
    var earlierMarkerCount = JSON.stringify(marProj2.wire).split('[Earlier steps in this task').length - 1;
    at.strictEqual(earlierMarkerCount, 1, 'Merged fold line replaces prior note cleanly without duplicating marker');
    console.log('Phase 5 Single-Turn Marathon stepFoldSnapshot Passed.');

    // P5.3 & P5.4: .idx.json Tail Seek, >64KB Blob Skip & On-Demand Disk recall_tool_result
    console.log('--- TEST P5.3/P5.4: .idx.json Tail Hydration & Disk recall_tool_result ---');
    var earlyBigBlob = 'EARLY_BLOB_HEADER_' + new Array(75000).join('B') + '_EARLY_BLOB_TAIL';
    var lateBigBlob = 'LATE_BLOB_HEADER_' + new Array(75000).join('L') + '_LATE_BLOB_TAIL';
    var blobHist = buildMultiTurnHistory(7, 4, earlyBigBlob); // call_p5_early at seq=3!
    // Put a late >64 KB blob in the newest turn as well
    for (var li = blobHist.length - 1; li >= 0; li--) {
      if (blobHist[li].role === 'tool') {
        blobHist[li].content = lateBigBlob;
        break;
      }
    }
    var convId = 'conv_p5_marathon';
    var chatsDir = csa.resolveChatsDir(env.ctx.globalStorageUri);
    var convObj = {
      id: convId,
      title: 'Marathon Blob Test',
      createdAt: 1000,
      updatedAt: 2000,
      schemaVersion: 5,
      storageFormat: 'jsonl_v1',
      _nextSeq: blobHist.length + 1,
      messages: blobHist
    };
    await jcs.writeFullJsonlConversation(chatsDir, convObj);
    await env.ctx.globalState.update('coderun_conversations_storage_index', {
      mode: 'file_offloaded',
      chatsDir: chatsDir
    });

    var blobBudget = rmb.resolveModelBudget({ window: 6000, modelName: 'test-model' });
    var blobProj = bw.buildWireMessages(blobHist, null, blobBudget, { systemPromptText: 'SYS', fixedTaxTokens: 500 }, null, caps);
    at.ok(blobProj.nextRecord && blobProj.nextRecord.ledgerSnapshot && blobProj.nextRecord.ledgerSnapshot.upToSeq >= 3, 'Early >64 KB blob turn is folded into ledgerSnapshot');
    await ccs.saveCompactionCheckpoint(env.ctx, convId, blobProj.nextRecord);

    var hydratedTail = await hh.hydrateHistoryFromStorageAsync(env.ctx, convId, [], {
      historyMode: 'host_authoritative',
      v2CompactionRecord: blobProj.nextRecord,
      skipBlobsUpToSeq: blobProj.nextRecord.stepFoldUpToSeq
    });
    at.ok(hydratedTail.length > 0 && hydratedTail[0].seq > blobProj.nextRecord.ledgerSnapshot.upToSeq, 'Tail hydration skips all pre-frontier JSONL lines');
    at.strictEqual(hydratedTail[hydratedTail.length - 2].content, lateBigBlob, 'Active tail >64 KB blob still hydrates cleanly');

    // Now simulate recall_tool_result when seq=3 is NOT in Host RAM mirror!
    var recallCtx = {
      extensionContext: env.ctx,
      conversationId: convId,
      getHistoryMessages: function getTailMirrorOnly() {
        return hydratedTail;
      }
    };
    var recalledBySeq = null;
    for await (var ev1 of recallToolResultTool({ seq: 3, startChar: 0, endChar: 200 }, recallCtx)) {
      recalledBySeq = ev1;
    }
    at.ok(recalledBySeq && recalledBySeq.success === true, 'recall_tool_result recovers pre-frontier seq=3 blob directly via .idx.json');
    at.ok(String(recalledBySeq.content).indexOf('EARLY_BLOB_HEADER_') !== -1, 'Recalled slice contains exact early blob start');

    var recalledByCallId = null;
    for await (var ev2 of recallToolResultTool({ tool_call_id: 'call_p5_early', startChar: 74990, endChar: 75100 }, recallCtx)) {
      recalledByCallId = ev2;
    }
    at.ok(recalledByCallId && recalledByCallId.success === true, 'recall_tool_result recovers pre-frontier blob by tool_call_id');
    at.ok(String(recalledByCallId.content).indexOf('_EARLY_BLOB_TAIL') !== -1, 'Recalled slice contains exact early blob tail');
    console.log('Phase 5 Tail Hydration & Disk Recall Passed.');

    // P5.5: Live Marathon Immutable Mirror Pruning Guard
    console.log('--- TEST P5.5: Live Marathon Immutable Mirror Pruning ---');
    var liveSessionCtx = {
      _isTailHydratedHistory: false,
      immutableUiMessages: buildSingleTurnMarathonHistory(85, 1) // 171 messages (> 160 threshold)
    };
    var removedCount = uh.pruneCompactedImmutableMirrorEntries(liveSessionCtx, 100, 1);
    at.ok(removedCount > 0, 'Prunes archived prefix past cutoff safely when mirror exceeds 120 messages');
    at.strictEqual(liveSessionCtx.immutableUiMessages[0].seq, 1, 'Preserves opening user anchor seq=1');
    at.notStrictEqual(liveSessionCtx.immutableUiMessages[1].role, 'tool', 'Pruning never leaves orphaned tool response right after anchor');
    at.strictEqual(liveSessionCtx._isTailHydratedHistory, true, 'Marks sessionCtx tail-hydrated after mirror pruning');

    var largeMirrorCtx = {
      immutableUiMessages: [
        { role: 'user', seq: 1, content: 'Keep this turn anchor' },
        { role: 'assistant', seq: 2, tool_calls: [{ id: 'tc_large', function: { name: 'read_file', arguments: '{}' } }] },
        { role: 'tool', seq: 3, tool_call_id: 'tc_large', content: 'X'.repeat(4194305) },
        { role: 'assistant', seq: 4, content: 'Recent tail' }
      ]
    };
    at.strictEqual(uh.shouldArchiveImmutableUiHistory(largeMirrorCtx), true, 'Large active history triggers archive before the message-count cap');
    var largeRemoved = uh.pruneCompactedImmutableMirrorEntries(largeMirrorCtx, 3, 1);
    at.strictEqual(largeRemoved, 2, 'Byte-triggered pruning can release large archived turns in small chats');
    at.deepStrictEqual(largeMirrorCtx.immutableUiMessages.map(function getSeq(message) { return message.seq; }), [1, 4], 'Keeps the turn anchor and recent assistant tail');
    console.log('Phase 5 Live Mirror Pruning Passed.');

    var archiveConversationId = 'conv_p5_archive_prune';
    await jcs.writeFullJsonlConversation(chatsDir, {
      id: archiveConversationId,
      schemaVersion: 5,
      messages: [{ role: 'user', seq: 1, msgId: 'archive_u1', content: 'Before archive' }]
    });
    await at.rejects(car.archiveCompactedHistoryMessages(env.ctx, archiveConversationId, [{
      role: 'user', seq: 1, msgId: 'archive_u1', content: 'Archived mirror revision'
    }]), /protected_prompt/);
    var archiveRes = await car.archiveCompactedHistoryMessages(env.ctx, archiveConversationId, [
      { role: 'user', seq: 1, msgId: 'archive_u1', content: 'Before archive' },
      { role: 'assistant', seq: 2, msgId: 'archive_a1', content: 'Archived mirror revision' }
    ]);
    var archivedConversation = await jcs.readFullJsonlConversation(chatsDir, archiveConversationId);
    at.strictEqual(archiveRes.ok, true, 'Archive helper calls the JSONL delta API with its required arguments');
    at.strictEqual(archivedConversation.messages[0].content, 'Before archive');
    at.strictEqual(archivedConversation.messages[1].content, 'Archived mirror revision');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
}
