// ==========================================
// ATOMIC FILE-BACKED MIGRATION BACKUP WRITER
// ==========================================

import * as fs from 'fs';
import * as path from 'path';
import * as cr from 'node:crypto';

async function computeFileSha256(filePath) {
  var hash = cr.createHash('sha256');
  var stream = fs.createReadStream(filePath, { highWaterMark: 65536 });
  for await (var chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

// Write v2 conversations once into globalStorageUri/backups and verify JSON read-back before migrating
export async function writeMigrationBackupFile(globalStorageUri, rawConversations) {
  var rootPath = globalStorageUri && (globalStorageUri.fsPath || globalStorageUri.path || (typeof globalStorageUri === 'string' ? globalStorageUri : ''));
  if (!rootPath) {
    return { ok: false, error: 'Missing globalStorageUri for migration backup' };
  }

  var serialized = typeof rawConversations === 'string'
    ? rawConversations
    : JSON.stringify(rawConversations || []);

  var backupsDir = path.join(rootPath, 'backups');
  var timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  var fileName = 'conversations_v2_backup_' + timestamp + '.json';
  var targetPath = path.join(backupsDir, fileName);
  var tempPath = targetPath + '.tmp';

  try {
    await fs.promises.mkdir(backupsDir, { recursive: true });
    await fs.promises.writeFile(tempPath, serialized, 'utf8');
    await fs.promises.rename(tempPath, targetPath);

    // Read back and verify exact JSON parse before allowing schema upgrade
    var readBack = await fs.promises.readFile(targetPath, 'utf8');
    var parsedOriginal = JSON.parse(serialized || '[]');
    var parsedVerify = JSON.parse(readBack || '[]');
    if (!Array.isArray(parsedVerify) || parsedVerify.length !== parsedOriginal.length || readBack.length !== serialized.length) {
      return { ok: false, error: 'Migration backup read-back length or array mismatch' };
    }

    var byteLen = Buffer.byteLength(readBack, 'utf8');
    console.log('[STORAGE] Verified v2 migration backup written (' + byteLen + ' bytes) at ' + targetPath);
    return { ok: true, filePath: targetPath, bytes: byteLen };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown backup error';
    console.error('[STORAGE] Migration backup failed:', errMsg);
    try {
      await fs.promises.unlink(tempPath);
    } catch (cleanErr) {
      console.debug('[STORAGE] Backup temp cleanup note:', cleanErr ? cleanErr.message : cleanErr);
    }
    return { ok: false, error: errMsg };
  }
}

// Write a single pre-v4 offloaded conversation backup atomically before lossless deduplication
export async function writeSingleChatBackupFile(globalStorageUri, conv) {
  var rootPath = globalStorageUri && (globalStorageUri.fsPath || globalStorageUri.path || (typeof globalStorageUri === 'string' ? globalStorageUri : ''));
  if (!rootPath || !conv || !conv.id) {
    return { ok: false, error: 'Missing globalStorageUri or conversation ID for single-chat backup' };
  }
  var safeId = String(conv.id).replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
  var backupsDir = path.join(rootPath, 'backups');
  var serialized = JSON.stringify(conv);
  var timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  var targetPath = path.join(backupsDir, 'conv_' + safeId + '_v3_backup_' + timestamp + '.json');
  var tempPath = targetPath + '.tmp';

  try {
    await fs.promises.mkdir(backupsDir, { recursive: true });
    await fs.promises.writeFile(tempPath, serialized, 'utf8');
    await fs.promises.rename(tempPath, targetPath);

    var readBack = await fs.promises.readFile(targetPath, 'utf8');
    var parsedVerify = JSON.parse(readBack || '{}');
    if (!parsedVerify || parsedVerify.id !== conv.id || readBack.length !== serialized.length) {
      return { ok: false, error: 'Single-chat backup verification mismatch for ' + safeId };
    }
    return { ok: true, filePath: targetPath, bytes: Buffer.byteLength(readBack, 'utf8') };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown single-chat backup error';
    try {
      await fs.promises.unlink(tempPath);
    } catch (cleanErr) {
      console.debug('[STORAGE] Single-chat backup tmp cleanup note:', cleanErr ? cleanErr.message : cleanErr);
    }
    return { ok: false, error: errMsg };
  }
}

// Copy a legacy chat backup without parsing or materializing its message array.
export async function writeSingleChatBackupFromFile(globalStorageUri, convId, sourcePath) {
  var rootPath = globalStorageUri && (globalStorageUri.fsPath || globalStorageUri.path || (typeof globalStorageUri === 'string' ? globalStorageUri : ''));
  if (!rootPath || !convId || !sourcePath) {
    return { ok: false, error: 'Missing globalStorageUri, conversation ID, or source path for streamed backup' };
  }
  var safeId = String(convId).replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
  var backupsDir = path.join(rootPath, 'backups');
  var timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  var targetPath = path.join(backupsDir, 'conv_' + safeId + '_v3_backup_' + timestamp + '_' + process.pid + '.json');
  var tempPath = targetPath + '.tmp';
  try {
    await fs.promises.mkdir(backupsDir, { recursive: true });
    await fs.promises.copyFile(sourcePath, tempPath, fs.constants.COPYFILE_EXCL);
    var sourceStat = await fs.promises.stat(sourcePath);
    var backupStat = await fs.promises.stat(tempPath);
    if (sourceStat.size !== backupStat.size ||
        await computeFileSha256(sourcePath) !== await computeFileSha256(tempPath)) {
      throw new Error('Streamed migration backup integrity check failed for ' + safeId);
    }
    await fs.promises.rename(tempPath, targetPath);
    return { ok: true, filePath: targetPath, bytes: backupStat.size };
  } catch (err) {
    try {
      await fs.promises.unlink(tempPath);
    } catch (cleanErr) {
      if (!cleanErr || cleanErr.code !== 'ENOENT') {
        console.debug('[STORAGE] Streamed backup temp cleanup note:', cleanErr ? cleanErr.message : cleanErr);
      }
    }
    return { ok: false, error: err ? err.message : 'Streamed migration backup failed' };
  }
}
