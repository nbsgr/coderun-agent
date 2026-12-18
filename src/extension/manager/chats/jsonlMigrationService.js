// jsonlMigrationService.js
// Lazily converts v4 legacy per-chat .json files into indexed append-only jsonl_v1 + blobs with backup & verification.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as jcs from '../../repository/chats/jsonlChatStore.js';
import * as wbf from '../../repository/chats/writeMigrationBackupFile.js';
import * as pbm from '../../repository/chats/pruneExpiredMigrationBackups.js';
import * as cm from './conversationSchemaMigrator.js';
import * as acs from './assignConversationSeq.js';
import * as cd from './conversationDeduplicator.js';

// ==========================================
// LAZY JSON -> JSONL_V1 MIGRATION SERVICE
// ==========================================

var _pendingJsonlMigrations = Object.create(null);

async function cleanupPartialJsonlArtifacts(chatsDir, convId) {
  var p = jcs.resolveJsonlPaths(chatsDir, convId);
  var files = [p.headPath, p.jsonlPath, p.idxPath];
  for (var i = 0; i < files.length; i++) {
    try {
      await fs.promises.unlink(files[i]);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        console.debug('[JSONL MIGRATE] Cleanup notice for ' + files[i] + ':', err ? err.message : err);
      }
    }
  }
  try {
    var names = await fs.promises.readdir(chatsDir);
    var pagePrefix = p.safeId + '.idxp.';
    for (var pageIndex = 0; pageIndex < names.length; pageIndex++) {
      if (names[pageIndex].indexOf(pagePrefix) !== 0) continue;
      try {
        await fs.promises.unlink(path.join(chatsDir, names[pageIndex]));
      } catch (pageErr) {
        if (!pageErr || pageErr.code !== 'ENOENT') {
          console.debug('[JSONL MIGRATE] Page cleanup note for ' + names[pageIndex] + ':', pageErr ? pageErr.message : pageErr);
        }
      }
    }
  } catch (scanErr) {
    if (!scanErr || scanErr.code !== 'ENOENT') {
      console.debug('[JSONL MIGRATE] Index page scan cleanup note:', scanErr ? scanErr.message : scanErr);
    }
  }
}

function normalizeLegacyToolMessage(message) {
  if (!message || typeof message !== 'object' || message.role !== 'tool') return message;
  var normalized = Object.assign({}, message);
  if (!normalized.result && typeof normalized.content === 'string') {
    var denied = normalized.content.indexOf('Permission denied by user') !== -1;
    normalized.result = {
      content: normalized.content,
      success: !denied
    };
    if (denied && !normalized.result.permissionRecord) {
      normalized.result.permissionRecord = {
        id: normalized.tool_call_id || 'perm_legacy',
        tool: normalized.tool_name || '',
        decision: 'deny',
        always: false,
        autoResolved: false
      };
    }
  }
  return normalized;
}

async function* streamCanonicalLegacyMessages(filePath, header, scan) {
  var currentVersion = Number(header.schemaVersion) || 0;
  if (currentVersion >= cm.CURRENT_CHAT_SCHEMA_VERSION && scan.alreadyNormalized) {
    for await (var currentMessage of jcs.streamLegacyJsonConversationMessages(filePath)) {
      yield currentMessage;
    }
    return;
  }

  var seqState = {
    nextSeq: Math.max(1, Number(header._nextSeq) || 1, scan.maxSeq + 1),
    index: 0,
    seenSeqs: Object.create(null),
    seenMsgIds: Object.create(null)
  };
  var checkpoint = header.compactCheckpoint;
  var checkpointIndex = checkpoint && typeof checkpoint.compactedUpTo === 'number'
    ? Math.max(0, Math.floor(checkpoint.compactedUpTo))
    : -1;

  for await (var sourceMessage of jcs.streamLegacyJsonConversationMessages(filePath)) {
    var message = normalizeLegacyToolMessage(sourceMessage);
    if (!message || typeof message !== 'object') {
      yield message;
      seqState.index++;
      continue;
    }
    message = Object.assign({}, message);
    message.kind = acs.inferMessageKind(message);
    var seq = message.seq;
    var validSeq = typeof seq === 'number' && Number.isFinite(seq) && seq > 0 &&
      Math.floor(seq) === seq && !Object.prototype.hasOwnProperty.call(seqState.seenSeqs, seq);
    if (validSeq) {
      seqState.seenSeqs[seq] = true;
    } else {
      while (Object.prototype.hasOwnProperty.call(seqState.seenSeqs, seqState.nextSeq)) seqState.nextSeq++;
      message.seq = seqState.nextSeq;
      seqState.seenSeqs[seqState.nextSeq] = true;
      seqState.nextSeq++;
    }
    var msgId = typeof message.msgId === 'string' ? message.msgId.trim() : '';
    if (!msgId || Object.prototype.hasOwnProperty.call(seqState.seenMsgIds, msgId)) {
      msgId = 'm_' + message.seq;
      var suffix = seqState.index;
      while (Object.prototype.hasOwnProperty.call(seqState.seenMsgIds, msgId)) {
        msgId = 'm_' + message.seq + '_' + suffix++;
      }
    }
    message.msgId = msgId;
    seqState.seenMsgIds[msgId] = true;
    message = cd.deduplicateToolMessage(message);
    if (seqState.index === checkpointIndex && checkpoint && !Number(checkpoint.compactedUpToSeq)) {
      checkpoint.compactedUpToSeq = message.seq;
    }
    seqState.index++;
    yield message;
  }
  header._nextSeq = seqState.nextSeq;
  header.schemaVersion = cm.CURRENT_CHAT_SCHEMA_VERSION;
}

// Upgrade one offloaded per-chat .json into jsonl_v1 atomically after backup and read-back verification
export async function migrateSingleChatToJsonl(extensionContext, convOrId, opts) {
  var convObj = (convOrId && typeof convOrId === 'object') ? convOrId : null;
  var convId = (convObj && convObj.id) || (typeof convOrId === 'string' ? convOrId : '');
  if (!extensionContext || !extensionContext.globalStorageUri || !convId) {
    return { migrated: false, error: 'Missing extensionContext or convId' };
  }

  if (_pendingJsonlMigrations[convId]) {
    return await _pendingJsonlMigrations[convId];
  }

  async function executeJsonlMigration() {
    var startedJsonlWrite = false;
    var chatsDir = '';
    try {
      chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      if (!chatsDir) {
        return { migrated: false, error: 'Missing chatsDir' };
      }
      if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
        return { migrated: false, alreadyCurrent: true };
      }

      var safeId = jcs.resolveJsonlPaths(chatsDir, convId).safeId;
      var legacyJsonPath = path.join(chatsDir, safeId + '.json');
      var legacyStat = null;
      try {
        legacyStat = await fs.promises.stat(legacyJsonPath);
      } catch (statErr) {
        if (!statErr || statErr.code !== 'ENOENT') throw statErr;
      }

      var expectedCount = 0;
      var writeRes = null;
      if (legacyStat && legacyStat.isFile()) {
        var legacyScan = await jcs.scanLegacyJsonConversation(legacyJsonPath);
        var legacyHeader = legacyScan.header;
        if (legacyHeader.id && legacyHeader.id !== convId) {
          throw new Error('Legacy conversation ID does not match its storage filename');
        }
        legacyHeader.id = convId;
        expectedCount = legacyScan.count;

        var backupRes = await wbf.writeSingleChatBackupFromFile(
          extensionContext.globalStorageUri,
          convId,
          legacyJsonPath
        );
        if (!backupRes || !backupRes.ok) {
          console.warn('[JSONL MIGRATE] Skipping streamed migration because backup failed for ' + convId);
          return { migrated: false, aborted: true, error: (backupRes && backupRes.error) || 'Backup failed' };
        }
        await pbm.pruneExpiredMigrationBackups(extensionContext.globalStorageUri, 14);

        startedJsonlWrite = true;
        writeRes = await jcs.writeJsonlConversationStream(
          chatsDir,
          legacyHeader,
          streamCanonicalLegacyMessages(legacyJsonPath, legacyHeader, legacyScan),
          opts
        );
        var legacyStatAfter = await fs.promises.stat(legacyJsonPath);
        if (legacyStatAfter.size !== legacyStat.size || legacyStatAfter.mtimeMs !== legacyStat.mtimeMs) {
          throw new Error('Legacy conversation changed during streamed migration; original file was retained');
        }
      } else {
        var sourceConv = convObj;
        if (!sourceConv || !Array.isArray(sourceConv.messages) || sourceConv.isWindowed === true) {
          sourceConv = await csa.loadSingleOffloadedConversation(extensionContext, convId);
        }
        if (!sourceConv || !sourceConv.id) return { migrated: false, notFound: true };
        var canonicalArr = cm.migrateConversationsPayload([sourceConv]);
        var canonicalConv = canonicalArr[0] || sourceConv;
        var objectBackup = await wbf.writeSingleChatBackupFile(extensionContext.globalStorageUri, sourceConv);
        if (!objectBackup || !objectBackup.ok) {
          console.warn('[JSONL MIGRATE] Skipping jsonl_v1 migration because backup failed for ' + convId);
          return { migrated: false, aborted: true, error: (objectBackup && objectBackup.error) || 'Backup failed' };
        }
        await pbm.pruneExpiredMigrationBackups(extensionContext.globalStorageUri, 14);
        expectedCount = Array.isArray(canonicalConv.messages) ? canonicalConv.messages.length : 0;
        startedJsonlWrite = true;
        writeRes = await jcs.writeFullJsonlConversation(chatsDir, canonicalConv, opts);
      }
      if (!writeRes || writeRes.ok !== true ||
          writeRes.storageFormat !== jcs.JSONL_FORMAT_VERSION ||
          writeRes.messageCount !== expectedCount) {
        console.error('[JSONL MIGRATE] JSONL integrity verification failed for ' + convId + ' — rolling back to .json');
        await cleanupPartialJsonlArtifacts(chatsDir, convId);
        return { migrated: false, aborted: true, error: 'Integrity verification failed after jsonl_v1 write' };
      }

      if (!(opts && opts.keepLegacyJson)) {
        try {
          await fs.promises.unlink(legacyJsonPath);
        } catch (unlinkErr) {
          if (!unlinkErr || unlinkErr.code !== 'ENOENT') {
            console.debug('[JSONL MIGRATE] Legacy json unlink note for ' + safeId + ':', unlinkErr ? unlinkErr.message : unlinkErr);
          }
        }
      }

      console.log('[JSONL MIGRATE] Migrated ' + convId + ' (' + expectedCount + ' messages) cleanly to jsonl_v1');
      return {
        migrated: true,
        storageFormat: jcs.JSONL_FORMAT_VERSION,
        messageCount: expectedCount
      };
    } catch (err) {
      if (startedJsonlWrite && chatsDir) {
        await cleanupPartialJsonlArtifacts(chatsDir, convId);
      }
      if (err && err.code === 'ENOENT') {
        console.debug('[JSONL MIGRATE] Migration skipped after target removal for ' + convId);
      } else {
        console.warn('[JSONL MIGRATE] Migration failed safely for ' + convId + ':', err ? err.message : err);
      }
      return { migrated: false, error: err ? err.message : 'Migration failed' };
    } finally {
      delete _pendingJsonlMigrations[convId];
    }
  }

  var migPromise = jcs.enqueueJsonlOperation(convId, executeJsonlMigration, csa.resolveChatsDir(extensionContext.globalStorageUri));
  _pendingJsonlMigrations[convId] = migPromise;
  return await migPromise;
}

// Schedule non-blocking background conversion when an offloaded legacy .json chat grows above threshold
export function maybeScheduleLazyJsonlMigration(extensionContext, conv, opts) {
  if (!extensionContext || !extensionContext.globalStorageUri || !conv || !conv.id) return;
  if (conv.storageFormat === jcs.JSONL_FORMAT_VERSION) return;
  var msgCount = Array.isArray(conv.messages) ? conv.messages.length : 0;
  var estBytes = (opts && typeof opts.minMessages === 'number') ? opts.minMessages : 40;
  if (!(opts && opts.force) && msgCount <= estBytes) {
    return;
  }
  var idxState = extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
    ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
    : null;
  if (!idxState || idxState.mode !== 'file_offloaded') return;
  function onLazyJsonlErr(err) {
    console.debug('[JSONL MIGRATE] Lazy background migration skipped:', err ? err.message : err);
  }
  migrateSingleChatToJsonl(extensionContext, conv).catch(onLazyJsonlErr);
}
