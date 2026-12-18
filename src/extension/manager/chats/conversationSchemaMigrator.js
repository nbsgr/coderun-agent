// ==========================================
// CONVERSATION SCHEMA MIGRATOR (V3 -> V4)
// ==========================================

import * as fs from 'fs';
import * as path from 'path';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as ak from '../../repository/chats/resolveConversationKey.js';
import * as jcs from '../../repository/chats/jsonlChatStore.js';
import * as wbf from '../../repository/chats/writeMigrationBackupFile.js';
import * as pbm from '../../repository/chats/pruneExpiredMigrationBackups.js';
import * as acs from './assignConversationSeq.js';
import * as cd from './conversationDeduplicator.js';

export var CURRENT_CHAT_SCHEMA_VERSION = 4;

var _pendingOffloadMigrations = Object.create(null);

// Normalize legacy tool call and tool result entries cleanly without data loss
function normalizeLegacyToolMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  if (msg.role === 'tool') {
    var normalizedTool = Object.assign({}, msg);
    if (!normalizedTool.result && typeof normalizedTool.content === 'string') {
      var deniedLegacy = normalizedTool.content.indexOf('Permission denied by user') !== -1;
      normalizedTool.result = {
        content: normalizedTool.content,
        success: !deniedLegacy
      };
      if (deniedLegacy && !normalizedTool.result.permissionRecord) {
        normalizedTool.result.permissionRecord = {
          id: normalizedTool.tool_call_id || 'perm_legacy',
          tool: normalizedTool.tool_name || '',
          decision: 'deny',
          always: false,
          autoResolved: false
        };
      }
    }
    return normalizedTool;
  }
  return msg;
}

// Check whether a conversation already conforms to schemaVersion 3 with stamped seq and kind
function isConversationAlreadyV3Normalized(conv) {
  if (!conv || typeof conv !== 'object') return true;
  if ((Number(conv.schemaVersion) || 0) < CURRENT_CHAT_SCHEMA_VERSION) return false;
  if (!Array.isArray(conv.messages)) return true;
  for (var i = 0; i < conv.messages.length; i++) {
    var msg = conv.messages[i];
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'tool' && !msg.result && typeof msg.content === 'string') return false;
    if (typeof msg.kind !== 'string' || !msg.kind) return false;
    if (typeof msg.seq !== 'number' || !Number.isFinite(msg.seq) || msg.seq <= 0 || Math.floor(msg.seq) !== msg.seq) {
      return false;
    }
  }
  return true;
}

// Upgrade a single conversation record to schemaVersion 4 non-destructively (seq/kind + strict tool dedupe)
function migrateSingleConversation(conv) {
  if (!conv || typeof conv !== 'object') return conv;
  if (isConversationAlreadyV3Normalized(conv)) return conv;
  var upgraded = Object.assign({}, conv);
  var normalizedList = [];
  if (Array.isArray(upgraded.messages)) {
    for (var i = 0; i < upgraded.messages.length; i++) {
      normalizedList.push(normalizeLegacyToolMessage(upgraded.messages[i]));
    }
  }
  var seqState = { _nextSeq: Number(upgraded._nextSeq) || 1 };
  upgraded.messages = acs.assignHostMessageSeqAndKind(normalizedList, seqState);
  upgraded._nextSeq = seqState._nextSeq;
  if (
    upgraded.compactCheckpoint &&
    typeof upgraded.compactCheckpoint === 'object' &&
    typeof upgraded.compactCheckpoint.compactedUpTo === 'number' &&
    upgraded.compactCheckpoint.compactedUpTo >= 0 &&
    !(typeof upgraded.compactCheckpoint.compactedUpToSeq === 'number' && upgraded.compactCheckpoint.compactedUpToSeq > 0) &&
    upgraded.messages.length > 0
  ) {
    var cpBoundIdx = Math.min(Math.floor(upgraded.compactCheckpoint.compactedUpTo), upgraded.messages.length - 1);
    var boundMsg = upgraded.messages[cpBoundIdx];
    if (boundMsg && typeof boundMsg.seq === 'number' && boundMsg.seq > 0) {
      upgraded.compactCheckpoint = Object.assign({}, upgraded.compactCheckpoint, {
        compactedUpToSeq: boundMsg.seq
      });
    }
  }
  return cd.deduplicateConversationRecord(upgraded, CURRENT_CHAT_SCHEMA_VERSION);
}

// Determine whether any stored conversation has a schemaVersion older than CURRENT_CHAT_SCHEMA_VERSION
export function needsSchemaMigration(rawOrList) {
  var parsed = rawOrList;
  if (typeof rawOrList === 'string') {
    try {
      parsed = JSON.parse(rawOrList || '[]');
    } catch (parseErr) {
      console.warn('[CHAT SCHEMA] Failed parsing payload for version check:', parseErr ? parseErr.message : parseErr);
      return false;
    }
  }
  if (!Array.isArray(parsed)) return false;
  for (var i = 0; i < parsed.length; i++) {
    var conv = parsed[i];
    if (!conv || typeof conv !== 'object') continue;
    var ver = Number(conv.schemaVersion) || 0;
    if (ver < CURRENT_CHAT_SCHEMA_VERSION) return true;
  }
  return false;
}

// Stamp and migrate serialized or parsed conversation collections to schemaVersion 3
export function migrateConversationsPayload(rawOrList) {
  var wasString = typeof rawOrList === 'string';
  var parsed = rawOrList;
  if (wasString) {
    try {
      parsed = JSON.parse(rawOrList || '[]');
    } catch (parseErr) {
      console.warn('[CHAT SCHEMA] Failed parsing stored conversations for migration:', parseErr ? parseErr.message : parseErr);
      return rawOrList;
    }
  }
  if (!Array.isArray(parsed)) return rawOrList;

  var migratedList = [];
  for (var i = 0; i < parsed.length; i++) {
    migratedList.push(migrateSingleConversation(parsed[i]));
  }
  return wasString ? JSON.stringify(migratedList) : migratedList;
}

// Back up v<=2 conversations to globalStorageUri/backups, verify read-back, migrate, and prune expired backups
export async function migrateStoredConversationsWithBackup(extensionContext) {
  var rawStored = cs.loadStoredConversations(extensionContext);
  if (!needsSchemaMigration(rawStored)) {
    var unchanged = migrateConversationsPayload(rawStored);
    return { payload: unchanged, migrated: false, aborted: false };
  }

  // Only write a backup file when globalStorageUri is available; abort migration if backup fails
  if (extensionContext && extensionContext.globalStorageUri) {
    var backupResult = await wbf.writeMigrationBackupFile(extensionContext.globalStorageUri, rawStored);
    if (!backupResult || !backupResult.ok) {
      console.error('[CHAT SCHEMA] Aborting v3 migration because file backup failed:', backupResult ? backupResult.error : 'unknown error');
      return { payload: rawStored, migrated: false, aborted: true, error: backupResult ? backupResult.error : 'backup failed' };
    }
    await pbm.pruneExpiredMigrationBackups(extensionContext.globalStorageUri, 14);
  }

  var upgradedPayload = migrateConversationsPayload(rawStored);
  await cs.saveStoredConversations(extensionContext, upgradedPayload);
  return { payload: upgradedPayload, migrated: true, aborted: false };
}

// Perform a non-blocking single-pass v4 backup + lossless deduplication for one offloaded chat on open
export async function migrateSingleOffloadedConversationOnOpen(extensionContext, conv) {
  if (!extensionContext || !extensionContext.globalStorageUri || !conv || !conv.id) {
    return { migrated: false };
  }
  if ((Number(conv.schemaVersion) || 0) >= CURRENT_CHAT_SCHEMA_VERSION && isConversationAlreadyV3Normalized(conv)) {
    return { migrated: false, alreadyCurrent: true };
  }
  var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
  if (!chatsDir) return { migrated: false };
  var safeId = await ak.resolveConversationKey(conv.id, chatsDir);
  var chatFilePath = path.join(chatsDir, safeId + '.json');
  var lockKey = chatFilePath;
  if (_pendingOffloadMigrations[lockKey]) {
    return { migrated: false, pending: true };
  }
  _pendingOffloadMigrations[lockKey] = true;
  try {
    var hasJsonlStorage = await jcs.hasJsonlConversationFiles(chatsDir, conv.id);
    if (!hasJsonlStorage && !fs.existsSync(chatFilePath)) {
      return { migrated: false, skippedMissing: true };
    }
    var backupRes = await wbf.writeSingleChatBackupFile(extensionContext.globalStorageUri, conv);
    if (!backupRes || !backupRes.ok) {
      console.warn('[CHAT SCHEMA] Skipping offloaded v4 migration because backup failed for ' + safeId + ':', backupRes ? backupRes.error : 'backup failed');
      return { migrated: false, aborted: true };
    }
    await pbm.pruneExpiredMigrationBackups(extensionContext.globalStorageUri, 14);
    if (!fs.existsSync(chatsDir)) {
      return { migrated: false, skippedMissing: true };
    }
    // Re-read and upgrade the latest on-disk record inside the file lock so concurrent renames or deltas are never overwritten
    if (await jcs.hasJsonlConversationFiles(chatsDir, conv.id)) {
      var jsonlUpdate = await jcs.transformFullJsonlConversation(chatsDir, conv.id, function upgradeFreshJsonlConv(freshJsonl) {
        if (isConversationAlreadyV3Normalized(freshJsonl)) {
          return freshJsonl;
        }
        return migrateSingleConversation(freshJsonl);
      });
      if (!jsonlUpdate || !jsonlUpdate.ok) {
        return { migrated: false, skippedMissing: Boolean(jsonlUpdate && jsonlUpdate.skippedMissing) };
      }
      if (!jsonlUpdate.updated) {
        return { migrated: false, alreadyCurrent: true };
      }
      return {
        migrated: true,
        revision: jsonlUpdate.conversation?.revision,
        schemaVersion: jsonlUpdate.conversation ? jsonlUpdate.conversation.schemaVersion : CURRENT_CHAT_SCHEMA_VERSION
      };
    }
    var legacyUpdate = await csa.updateLegacyJsonConversationAtomic(extensionContext, conv.id, function upgradeFreshLegacyConv(freshConv) {
      if (isConversationAlreadyV3Normalized(freshConv)) {
        return freshConv;
      }
      return migrateSingleConversation(freshConv);
    });
    if (!legacyUpdate || !legacyUpdate.ok) {
      return { migrated: false, skippedMissing: Boolean(legacyUpdate && legacyUpdate.skippedMissing) };
    }
    if (!legacyUpdate.updated) {
      return { migrated: false, alreadyCurrent: true };
    }
    return {
      migrated: true,
      revision: legacyUpdate.conversation?.revision,
      schemaVersion: legacyUpdate.conversation ? legacyUpdate.conversation.schemaVersion : CURRENT_CHAT_SCHEMA_VERSION
    };
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      console.warn('[CHAT SCHEMA] Single-chat v4 migration fallback for ' + safeId + ':', err ? err.message : err);
    }
    return { migrated: false, error: err ? err.message : 'migration error' };
  } finally {
    delete _pendingOffloadMigrations[lockKey];
  }
}
