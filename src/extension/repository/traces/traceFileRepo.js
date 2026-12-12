// ==========================================
// EXECUTION TRACE FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';

var _tmpFileSeq = 0;
var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280];

function waitTraceDelayMs(ms) {
  return new Promise(function resolveTraceDelay(resolve) {
    setTimeout(resolve, ms);
  });
}

// Write trace JSON atomically via temp file + rename with multi-step backoff retry fallback
export async function atomicWriteTraceJson(filePath, jsonStr) {
  _tmpFileSeq += 1;
  var tmpPath = filePath + '.tmp.' + process.pid + '.' + _tmpFileSeq;
  try {
    await fs.writeFile(tmpPath, jsonStr, 'utf-8');
    var lastErr = null;
    for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (renameErr) {
        lastErr = renameErr;
        var errCode = renameErr && renameErr.code ? String(renameErr.code) : '';
        if ((errCode === 'EPERM' || errCode === 'EBUSY') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
          await waitTraceDelayMs(WINDOWS_RENAME_BACKOFF_MS[attempt]);
          continue;
        }
        if (errCode === 'EPERM' || errCode === 'EBUSY' || errCode === 'EXDEV') {
          console.warn('[REPO:TRACE] Atomic rename blocked (' + (renameErr ? renameErr.message : errCode) + '); using direct write fallback.');
          await fs.writeFile(filePath, jsonStr, 'utf-8');
          return;
        }
        throw renameErr;
      }
    }
    throw lastErr;
  } finally {
    try {
      if (existsSync(tmpPath)) {
        await fs.unlink(tmpPath);
      }
    } catch (unlinkErr) {
      console.debug('[REPO:TRACE] Non-fatal temp trace cleanup skip:', unlinkErr ? unlinkErr.message : unlinkErr);
    }
  }
}

// Preserve unreadable or corrupt trace file with a .corrupt-<timestamp> suffix
export async function backupCorruptTraceFile(filePath) {
  var backupPath = filePath + '.corrupt-' + Date.now();
  try {
    await fs.rename(filePath, backupPath);
    console.warn('[REPO:TRACE] Preserved unreadable trace file at ' + backupPath);
    return backupPath;
  } catch (renameErr) {
    try {
      await fs.copyFile(filePath, backupPath);
      console.warn('[REPO:TRACE] Copied unreadable trace file to ' + backupPath + ' (' + (renameErr ? renameErr.message : '') + ')');
      return backupPath;
    } catch (copyErr) {
      console.warn('[REPO:TRACE] Failed to preserve unreadable trace file at ' + filePath + ':', copyErr ? copyErr.message : copyErr);
      return '';
    }
  }
}
