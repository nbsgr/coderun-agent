// ==========================================
// EXECUTION TRACE FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import * as cr from 'node:crypto';
import * as tm from 'node:timers/promises';

var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280];

// Keep the previous snapshot readable until its replacement has been flushed and renamed.
export async function atomicWriteTraceJson(filePath, jsonStr) {
  var tmpPath = filePath + '.tmp.' + cr.randomUUID();
  var handle = await fs.open(tmpPath, 'wx');
  try {
    try {
      await handle.writeFile(jsonStr, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // A blocked rename must fail the save. Direct writes can leave mixed JSON snapshots.
    for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (renameErr) {
        var errCode = renameErr && renameErr.code ? String(renameErr.code) : '';
        if ((errCode === 'EPERM' || errCode === 'EBUSY') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
          await tm.setTimeout(WINDOWS_RENAME_BACKOFF_MS[attempt]);
          continue;
        }
        throw renameErr;
      }
    }
  } catch (error) {
    try {
      await fs.unlink(tmpPath);
    } catch (cleanupError) {
      console.warn('[REPO:TRACE] Unable to clean temporary snapshot:', cleanupError.message);
    }
    throw error;
  }
}

// Leave the live file in place until the next atomic replacement succeeds.
export async function backupCorruptTraceFile(filePath) {
  var backupPath = filePath + '.corrupt-' + Date.now() + '-' + cr.randomUUID();
  var original = await fs.readFile(filePath);
  await fs.writeFile(backupPath, original, { flag: 'wx', flush: true });
  if (!original.equals(await fs.readFile(backupPath))) throw new Error('[REPO:TRACE] Backup verification failed');
  console.warn('[REPO:TRACE] Preserved unreadable trace file at ' + backupPath);
  return backupPath;
}
