// jsonlMigrationService.js
// Lazily converts v4 legacy per-chat .json files into indexed append-only jsonl_v1 + blobs with backup & verification.
// Pure functions, traditional function declarations only.

import * as fs from 'fs';
import * as path from 'path';
import * as cr from 'node:crypto';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as jcs from '../../repository/chats/jsonlChatStore.js';
import * as wbf from '../../repository/chats/writeMigrationBackupFile.js';
import * as pbm from '../../repository/chats/pruneExpiredMigrationBackups.js';
import * as cm from './conversationSchemaMigrator.js';

// ==========================================
// LAZY JSON -> JSONL_V1 MIGRATION SERVICE
// ==========================================

var _pendingJsonlMigrations = Object.create(null);

function computeMessageArrayIntegrityDigest(messages) {
  var h = cr.createHash('sha256');
  var arr = Array.isArray(messages) ? messages : [];
  h.update('count:' + arr.length + '\n');
  for (var i = 0; i < arr.length; i++) {
    var m = arr[i];
    if (!m || typeof m !== 'object') continue;
    var rText = (m.result && typeof m.result.content === 'string') ? m.result.content : '';
    var cText = typeof m.content === 'string' ? m.content : '';
    h.update(String(m.seq || 0) + '|' + String(m.role || '') + '|' + cText + '|' + rText + '\n');
  }
  return h.digest('hex');
}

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
    try {
      var chatsDir = csa.resolveChatsDir(extensionContext.globalStorageUri);
      if (!chatsDir) {
        return { migrated: false, error: 'Missing chatsDir' };
      }
      if (await jcs.hasJsonlConversationFiles(chatsDir, convId)) {
        return { migrated: false, alreadyCurrent: true };
      }

      var sourceConv = convObj;
      if (!sourceConv || !Array.isArray(sourceConv.messages)) {
        sourceConv = await csa.loadSingleOffloadedConversation(extensionContext, convId);
      }
      if (!sourceConv || !sourceConv.id) {
        return { migrated: false, notFound: true };
      }
      if (sourceConv.isWindowed === true) {
        sourceConv = await csa.loadSingleOffloadedConversation(extensionContext, convId);
      }

      var canonicalArr = cm.migrateConversationsPayload([sourceConv]);
      var canonicalConv = canonicalArr[0] || sourceConv;

      // Always write and verify pre-migration backup before switching container formats
      var backupRes = await wbf.writeSingleChatBackupFile(extensionContext.globalStorageUri, canonicalConv);
      if (!backupRes || !backupRes.ok) {
        console.warn('[JSONL MIGRATE] Skipping jsonl_v1 migration because backup failed for ' + convId);
        return { migrated: false, aborted: true, error: (backupRes && backupRes.error) || 'Backup failed' };
      }
      await pbm.pruneExpiredMigrationBackups(extensionContext.globalStorageUri, 14);

      var expectedDigest = computeMessageArrayIntegrityDigest(canonicalConv.messages);
      var expectedCount = Array.isArray(canonicalConv.messages) ? canonicalConv.messages.length : 0;

      await jcs.writeFullJsonlConversation(chatsDir, canonicalConv, opts);

      var verifiedConv = await jcs.readFullJsonlConversation(chatsDir, convId, { hydrateBlobs: true });
      var actualCount = (verifiedConv && Array.isArray(verifiedConv.messages)) ? verifiedConv.messages.length : -1;
      var actualDigest = computeMessageArrayIntegrityDigest(verifiedConv ? verifiedConv.messages : []);

      if (!verifiedConv || verifiedConv.id !== canonicalConv.id || actualCount !== expectedCount || actualDigest !== expectedDigest) {
        console.error('[JSONL MIGRATE] Read-back verification mismatch for ' + convId + ' — rolling back to .json');
        await cleanupPartialJsonlArtifacts(chatsDir, convId);
        return { migrated: false, aborted: true, error: 'Verification mismatch after jsonl_v1 write' };
      }

      if (!(opts && opts.keepLegacyJson)) {
        var safeId = String(convId).replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
        var legacyJsonPath = path.join(chatsDir, safeId + '.json');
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

  var migPromise = executeJsonlMigration();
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
  migrateSingleChatToJsonl(extensionContext, conv).catch(function onLazyJsonlErr(err) {
    console.debug('[JSONL MIGRATE] Lazy background migration skipped:', err ? err.message : err);
  });
}
