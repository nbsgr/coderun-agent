// ==========================================
// EXECUTION TRACE FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';

var _tmpFileSeq = 0;

function resolveDelay20ms(resolve) {
  setTimeout(resolve, 20);
}

// Write trace JSON atomically via temp file + rename with retry fallback
export async function atomicWriteTraceJson(filePath, jsonStr) {
  _tmpFileSeq += 1;
  var tmpPath = filePath + '.tmp.' + process.pid + '.' + _tmpFileSeq;
  try {
    await fs.writeFile(tmpPath, jsonStr, 'utf-8');
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (renameErr) {
      var errCode = renameErr && renameErr.code ? String(renameErr.code) : '';
      if (errCode === 'EPERM' || errCode === 'EBUSY' || errCode === 'EXDEV') {
        await new Promise(resolveDelay20ms);
        try {
          await fs.rename(tmpPath, filePath);
          return;
        } catch (retryErr) {
          console.warn('[REPO:TRACE] Atomic rename blocked (' + (retryErr ? retryErr.message : errCode) + '); using direct write fallback.');
          await fs.writeFile(filePath, jsonStr, 'utf-8');
          return;
        }
      }
      throw renameErr;
    }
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
