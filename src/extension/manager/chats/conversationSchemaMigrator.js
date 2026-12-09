// ==========================================
// CONVERSATION SCHEMA MIGRATOR (V3)
// ==========================================

import * as cs from '../../repository/chats/conversationStore.js';
import * as wbf from '../../repository/chats/writeMigrationBackupFile.js';
import * as pbm from '../../repository/chats/pruneExpiredMigrationBackups.js';
import * as acs from './assignConversationSeq.js';

export var CURRENT_CHAT_SCHEMA_VERSION = 3;

// Normalize legacy tool call and tool result entries cleanly without data loss
function normalizeLegacyToolMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  if (msg.role === 'tool') {
    var normalizedTool = Object.assign({}, msg);
    if (!normalizedTool.result && typeof normalizedTool.content === 'string') {
      var deniedLegacy = normalizedTool.content.indexOf('Permission denied by user') !== -1;
      normalizedTool.result = {
        content: normalizedTool.content,
        message: normalizedTool.content,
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

// Upgrade a single conversation record to schemaVersion 3 non-destructively (no CompactionRecord created)
function migrateSingleConversation(conv) {
  if (!conv || typeof conv !== 'object') return conv;
  var upgraded = Object.assign({}, conv);
  upgraded.schemaVersion = CURRENT_CHAT_SCHEMA_VERSION;
  var normalizedList = [];
  if (Array.isArray(upgraded.messages)) {
    for (var i = 0; i < upgraded.messages.length; i++) {
      normalizedList.push(normalizeLegacyToolMessage(upgraded.messages[i]));
    }
  }
  var seqState = { _nextSeq: Number(upgraded._nextSeq) || 1 };
  upgraded.messages = acs.assignHostMessageSeqAndKind(normalizedList, seqState);
  upgraded._nextSeq = seqState._nextSeq;
  return upgraded;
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
