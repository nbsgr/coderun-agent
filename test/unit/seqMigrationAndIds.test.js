// ==========================================
// PR B1: SEQ, UNIQUE IDs, KIND & MIGRATION TESTS
// ==========================================

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as nc from '../../src/extension/tools/shared/normalizeConversationToolCallId.js';
import * as pt from '../../src/extension/tools/shared/pairConversationToolCalls.js';
import * as eb from '../../src/extension/manager/agent/executeToolBatch.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as uh from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as csm from '../../src/extension/manager/chats/conversationSchemaMigrator.js';
import * as ccs from '../../src/extension/repository/chats/compactionCheckpointStore.js';
import * as pbm from '../../src/extension/repository/chats/pruneExpiredMigrationBackups.js';
import * as psc from '../../src/extension/manager/chats/preserveStoredConversations.js';

// Extract genuine user-prompt groups cleanly using migrated kind markers
function extractUserGroupsByKind(messages) {
  var groups = [];
  var current = null;
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (!m) continue;
    if (m.role === 'user' && m.kind === 'user') {
      current = { prompt: m.content, items: [] };
      groups.push(current);
    } else if (current && m.kind !== 'notice' && m.kind !== 'checkpoint') {
      current.items.push(m.role + ':' + (m.tool_name || m.content || ''));
    }
  }
  return groups;
}

// Verify normalizeConversationToolCallId keeps safe <= 40-char unique IDs and single-site batch pairing (U1, T3)
async function verifyToolCallIdNormalizationAndPairing(ctx) {
  var used = {};
  var id1 = nc.normalizeConversationToolCallId('call_0', 1, used);
  var id2 = nc.normalizeConversationToolCallId('call_0', 2, used);
  var longRaw = 'tooluse_very_long_provider_identifier_exceeding_forty_chars_123456';
  var id3 = nc.normalizeConversationToolCallId(longRaw, 412, used);
  var invalidRaw = 'call:with/bad chars!';
  var id4 = nc.normalizeConversationToolCallId(invalidRaw, 413, used);

  assert.strictEqual(id1, 'call_0');
  assert.strictEqual(id2, 'call_0__s2');
  assert.ok(id3.length <= 40 && id3.endsWith('__s412'), 'Long ID trims prefix only and keeps __s412 suffix <= 40 chars');
  assert.ok(/^[A-Za-z0-9_-]+$/.test(id4) && id4.endsWith('__s413'), 'Invalid chars normalized cleanly to safe charset');

  // Verify single-site normalization inside executeToolBatch keeps assistant.tool_calls and tool_call_id strictly equal
  tr.register({
    name: 'mock_echo_b1',
    description: 'mock echo',
    parameters: {},
    handler: async function* execEcho(args) {
      yield { type: 'tool_result', success: true, result: 'echo:' + (args.v || '') };
    }
  });

  var historyMsgs = [
    { role: 'user', content: 'Run twice' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'dup_0', type: 'function', function: { name: 'mock_echo_b1', arguments: '{"v":"1"}' } }] },
    { role: 'tool', tool_call_id: 'dup_0', tool_name: 'mock_echo_b1', content: 'echo:1' }
  ];
  var batchMsgs = historyMsgs.slice();
  await eb.runToolCallBatch({
    completedToolCalls: [{ id: 'dup_0', function: { name: 'mock_echo_b1', arguments: { v: '2' } } }],
    workspace: ctx.workspace,
    sessionId: 'sess_id_b1',
    traceStepIndex: 5,
    sendEvent: function noopE() {},
    askPermission: async function allowA() { return true; },
    promptText: 'Run twice',
    history: historyMsgs,
    sessionCtx: { immutableUiMessages: historyMsgs.slice() },
    signal: { stopped: false, aborted: false },
    pendingSyncSubagents: [],
    messages: batchMsgs,
    iterationContent: 'Calling tool',
    iterationThinking: 'Thinking trace',
    iterationThinkingKey: 'thinking',
    sendHistoryUpdate: function noopS() {}
  });
  tr.unregister('mock_echo_b1');

  var secondAsst = batchMsgs[3];
  var secondTool = batchMsgs[4];
  assert.ok(secondAsst && secondAsst.tool_calls && secondAsst.tool_calls[0].id !== 'dup_0', 'Colliding ID normalized on assistant');
  assert.strictEqual(secondTool.tool_call_id, secondAsst.tool_calls[0].id, 'Tool result reads exact normalized assistant ID');

  // Verify legacy duplicate IDs pair positionally inside group (T3)
  var legacyGroup = [
    { role: 'user', content: 'Legacy duplicate calls' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'call_dup', function: { name: 'read_file', arguments: '{"file_path":"a.js"}' } },
        { id: 'call_dup', function: { name: 'read_file', arguments: '{"file_path":"b.js"}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'call_dup', content: 'content_a' },
    { role: 'tool', tool_call_id: 'call_dup', content: 'content_b' }
  ];
  var paired = pt.pairGroupToolResults(legacyGroup);
  assert.strictEqual(paired.length, 2);
  assert.strictEqual(paired[0].toolMsg.content, 'content_a');
  assert.strictEqual(paired[1].toolMsg.content, 'content_b');
}

// Verify monotonic host seq invariant across live streaming updates and full storage preservation
async function verifyHostSeqAndImmutablePreservation() {
  var sessionCtx = {};
  var seeded = uh.seedImmutableUiHistory(sessionCtx, [
    { role: 'user', content: 'First prompt' }
  ]);
  assert.strictEqual(seeded[0].seq, 1);
  assert.strictEqual(seeded[0].kind, 'user');

  var callArr = [{
    id: 'tc_seq_1',
    type: 'function',
    function: { name: 'read_file', arguments: '{"file_path":"app.js"}' }
  }];
  var sync1 = uh.syncImmutableUiHistory(sessionCtx, [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'Let me read', thinking: 'Deep reasoning...', tool_calls: callArr },
    { role: 'tool', tool_call_id: 'tc_seq_1', tool_name: 'read_file', content: 'Pending execution...', result: { status: 'pending', message: 'Pending execution...' } }
  ]);
  var pendingSeq = sync1[2].seq;
  assert.ok(sync1[1].seq > sync1[0].seq && pendingSeq > sync1[1].seq, 'Host seq increases strictly');

  // Updating pending tool in place must keep exact original seq and full content/thinking
  var sync2 = uh.syncImmutableUiHistory(sessionCtx, [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'Let me read', tool_calls: callArr },
    { role: 'tool', tool_call_id: 'tc_seq_1', tool_name: 'read_file', content: 'full file body here', result: { outcomeStatus: 'succeeded', success: true, content: 'full file body here' } }
  ]);
  assert.strictEqual(sync2[2].seq, pendingSeq, 'In-place tool update preserves original seq');
  assert.strictEqual(sync2[1].thinking, 'Deep reasoning...', 'Mirror preserves assistant thinking');
  assert.strictEqual(sync2[2].content, 'full file body here', 'Mirror stores actual full tool output');

  // GlobalStorage saver protector must never overwrite thinking/content/tool_calls/outputs
  var existingStore = [{
    id: 'c_b1_keep',
    messages: sync2
  }];
  var strippedIncoming = [{
    id: 'c_b1_keep',
    messages: [
      { role: 'user', content: 'First prompt' },
      { role: 'assistant', content: '', tool_calls: [] },
      { role: 'tool', tool_call_id: 'tc_seq_1', content: '✅ Read file successfully' }
    ]
  }];
  var protectedOut = psc.preserveStoredConversationToolData(existingStore, strippedIncoming);
  assert.strictEqual(protectedOut[0].messages[1].thinking, 'Deep reasoning...', 'Protected store retains assistant thinking');
  assert.strictEqual(protectedOut[0].messages[1].content, 'Let me read', 'Protected store retains assistant content');
  assert.strictEqual(protectedOut[0].messages[1].tool_calls.length, 1, 'Protected store retains tool_calls');
  assert.strictEqual(protectedOut[0].messages[2].content, 'full file body here', 'Protected store retains full tool output');
}

// Verify v2->v3 migration kind backfill (R2), atomic file backup/abort (A3, R9), backup pruning, and lazy CompactionRecord (T4)
async function verifyKindBackfillAndFileBackupMigration() {
  var v2ChatWithNudges = {
    id: 'conv_mig_r2',
    schemaVersion: 2,
    messages: [
      { role: 'user', content: 'Task one' },
      { role: 'assistant', content: 'Step 1' },
      { role: 'user', isSystemFeedback: true, content: 'Feedback nudge 1' },
      { role: 'user', source: 'runtime_feedback', content: 'Execution guard nudge' },
      { role: 'user', content: '[SYSTEM RUNTIME NOTICE: REVIEW]\nFix issue' },
      { role: 'assistant', content: 'Step 2' },
      { role: 'user', _isCompactedCheckpoint: true, content: '## COMPACTED CONTEXT CHECKPOINT (1-2)\nSummary' },
      { role: 'user', content: 'Task two' },
      { role: 'assistant', content: 'Done two' }
    ]
  };
  var v2ChatClean = {
    id: 'conv_mig_clean',
    schemaVersion: 2,
    messages: [
      { role: 'user', content: 'Task one' },
      { role: 'assistant', content: 'Step 1' },
      { role: 'assistant', content: 'Step 2' },
      { role: 'user', content: 'Task two' },
      { role: 'assistant', content: 'Done two' }
    ]
  };

  var migNudges = csm.migrateConversationsPayload([v2ChatWithNudges])[0];
  var migClean = csm.migrateConversationsPayload([v2ChatClean])[0];
  assert.strictEqual(migNudges.schemaVersion, csm.CURRENT_CHAT_SCHEMA_VERSION);
  assert.strictEqual(migNudges.messages[2].kind, 'notice');
  assert.strictEqual(migNudges.messages[3].kind, 'notice');
  assert.strictEqual(migNudges.messages[4].kind, 'notice');
  assert.strictEqual(migNudges.messages[6].kind, 'checkpoint');
  assert.strictEqual(migNudges.messages[0].kind, 'user');
  assert.deepStrictEqual(extractUserGroupsByKind(migNudges.messages), extractUserGroupsByKind(migClean.messages), 'Migrated chat with nudges groups identically to clean chat');

  // Test file backup + lazy CompactionRecord (T4) + expired pruning (A3)
  var tmpStorageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-b1-mig-'));
  try {
    var gsMap = { coderun_conversations: JSON.stringify([v2ChatWithNudges]) };
    var mockCtx = {
      globalStorageUri: { fsPath: tmpStorageRoot },
      globalState: {
        get: function getFn(k, defVal) { return Object.prototype.hasOwnProperty.call(gsMap, k) ? gsMap[k] : defVal; },
        update: async function updFn(k, val) { gsMap[k] = val; }
      }
    };

    var migRes = await csm.migrateStoredConversationsWithBackup(mockCtx);
    assert.strictEqual(migRes.migrated, true);
    assert.strictEqual(migRes.aborted, false);
    assert.strictEqual(ccs.loadCompactionCheckpoint(mockCtx, 'conv_mig_r2'), null, 'Migration does NOT create CompactionRecord eagerly (T4)');
    assert.strictEqual(gsMap.coderun_conversations_v2_backup, undefined, 'No duplicate globalState backup key created (A3)');

    var backupsDir = path.join(tmpStorageRoot, 'backups');
    var backupFiles = fs.readdirSync(backupsDir);
    assert.strictEqual(backupFiles.length, 1, 'Exactly one file backup created in globalStorageUri/backups');

    // Prune expired backups > 14 days
    var oldBackup = path.join(backupsDir, 'conversations_v2_backup_old.json');
    fs.writeFileSync(oldBackup, '[]', 'utf8');
    var oldDate = new Date(Date.now() - (20 * 24 * 60 * 60 * 1000));
    fs.utimesSync(oldBackup, oldDate, oldDate);
    var pruneRes = await pbm.pruneExpiredMigrationBackups(mockCtx.globalStorageUri, 14);
    assert.strictEqual(pruneRes.deleted, 1, 'Expired backup older than 14 days pruned');
    assert.strictEqual(fs.readdirSync(backupsDir).length, 1, 'Fresh backup retained');

    // Simulated backup write failure aborts migration untouched (R9)
    var blockedFileAsDir = path.join(tmpStorageRoot, 'blocked_file');
    fs.writeFileSync(blockedFileAsDir, 'not-a-directory', 'utf8');
    var v2OrigJson = JSON.stringify([{ id: 'conv_abort', schemaVersion: 2, messages: [{ role: 'user', content: 'Keep v2' }] }]);
    var abortGs = { coderun_conversations: v2OrigJson };
    var abortCtx = {
      globalStorageUri: { fsPath: blockedFileAsDir },
      globalState: {
        get: function gAbort(k, d) { return Object.prototype.hasOwnProperty.call(abortGs, k) ? abortGs[k] : d; },
        update: async function uAbort(k, v) { abortGs[k] = v; }
      }
    };
    var abortRes = await csm.migrateStoredConversationsWithBackup(abortCtx);
    assert.strictEqual(abortRes.aborted, true, 'Migration aborts cleanly on backup write error');
    assert.strictEqual(abortGs.coderun_conversations, v2OrigJson, 'Original v2 store untouched after backup abort');

    // Verify dedicated external checkpoint store writes only to coderun_compaction_checkpoints
    await ccs.saveCompactionCheckpoint(mockCtx, 'conv_mig_r2', { schemaVersion: 1, frontiers: { reasoningSeq: 5, toolSeq: 3, narrationSeq: 0, foldSeq: 0 } });
    assert.ok(ccs.loadCompactionCheckpoint(mockCtx, 'conv_mig_r2').frontiers.reasoningSeq === 5);
    var savedConvCheck = JSON.parse(gsMap.coderun_conversations);
    assert.strictEqual(savedConvCheck[0].schemaVersion, csm.CURRENT_CHAT_SCHEMA_VERSION, 'External checkpoint save never mutates coderun_conversations');
  } finally {
    fs.rmSync(tmpStorageRoot, { recursive: true, force: true });
  }
}

export async function runSeqMigrationAndIdsTests(ctx) {
  await verifyToolCallIdNormalizationAndPairing(ctx);
  await verifyHostSeqAndImmutablePreservation();
  await verifyKindBackfillAndFileBackupMigration();
  console.log('✓ PR B1 Passed: Host seq, single-site <=40-char tool_call_id normalization, kind backfill, atomic file backup, and separate CompactionRecord store verified.');
}
