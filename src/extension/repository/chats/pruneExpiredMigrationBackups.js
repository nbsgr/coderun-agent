// ==========================================
// MIGRATION BACKUP RETENTION CLEANUP
// ==========================================

import * as fs from 'fs';
import * as path from 'path';

var DEFAULT_BACKUP_RETENTION_DAYS = 14;
var BACKUP_FILE_PREFIX = 'conversations_v2_backup_';

// Prune expired v2 migration backup files older than retentionDays from globalStorageUri/backups
export async function pruneExpiredMigrationBackups(globalStorageUri, retentionDays) {
  var rootPath = globalStorageUri && (globalStorageUri.fsPath || globalStorageUri.path || (typeof globalStorageUri === 'string' ? globalStorageUri : ''));
  if (!rootPath) return { deleted: 0 };

  var days = (typeof retentionDays === 'number' && Number.isFinite(retentionDays) && retentionDays >= 0)
    ? retentionDays
    : DEFAULT_BACKUP_RETENTION_DAYS;
  var cutoffMs = Date.now() - (days * 24 * 60 * 60 * 1000);
  var backupsDir = path.join(rootPath, 'backups');
  var deleted = 0;

  try {
    var entries = await fs.promises.readdir(backupsDir);
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i];
      if (!name || name.indexOf(BACKUP_FILE_PREFIX) !== 0 || !name.endsWith('.json')) continue;
      var fullPath = path.join(backupsDir, name);
      try {
        var st = await fs.promises.stat(fullPath);
        if (st && st.mtimeMs < cutoffMs) {
          await fs.promises.unlink(fullPath);
          deleted++;
        }
      } catch (statErr) {
        console.debug('[STORAGE] Skipping backup stat/unlink for ' + name + ':', statErr ? statErr.message : statErr);
      }
    }
    if (deleted > 0) {
      console.log('[STORAGE] Pruned ' + deleted + ' expired migration backup file(s)');
    }
  } catch (dirErr) {
    if (dirErr && dirErr.code !== 'ENOENT') {
      console.warn('[STORAGE] Migration backup prune warning:', dirErr ? dirErr.message : dirErr);
    }
  }
  return { deleted: deleted };
}
