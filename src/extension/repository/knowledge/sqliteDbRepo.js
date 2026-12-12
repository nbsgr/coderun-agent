// ==========================================
// SQLITE DATABASE FILE AND QUERY REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import * as pa from 'path';

var _saveQueue = Promise.resolve();
var _sqliteTmpSeq = 0;
var WINDOWS_RENAME_BACKOFF_MS = [40, 120, 280];

function waitRenameDelayMs(ms) {
  return new Promise(function onSqliteWait(resolve) {
    setTimeout(resolve, ms);
  });
}

async function renameAtomicWithRetry(tmpPath, targetPath) {
  var lastErr = null;
  for (var attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
    try {
      await fs.rename(tmpPath, targetPath);
      return true;
    } catch (err) {
      lastErr = err;
      var code = err && err.code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < WINDOWS_RENAME_BACKOFF_MS.length) {
        await waitRenameDelayMs(WINDOWS_RENAME_BACKOFF_MS[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// Serialize SQLite binary exports and atomic disk writes onto one sequential promise queue
export function enqueueDbFileWrite(db, dbPath) {
  if (!db || !dbPath) {
    return Promise.resolve();
  }

  async function performExportAndWrite() {
    if (!db || !dbPath) {
      return;
    }
    _sqliteTmpSeq += 1;
    var tmpPath = dbPath + '.tmp.' + process.pid + '.' + _sqliteTmpSeq + '.' + Date.now();
    try {
      var data = db.export();
      await fs.mkdir(pa.dirname(dbPath), { recursive: true });
      await fs.writeFile(tmpPath, Buffer.from(data));
      await renameAtomicWithRetry(tmpPath, dbPath);
    } catch (exportOrWriteErr) {
      console.error('[REPO:SQLITE] Failed to persist project DB:', exportOrWriteErr ? exportOrWriteErr.message : exportOrWriteErr);
      try {
        await fs.unlink(tmpPath);
      } catch (cleanErr) {
        console.debug('[REPO:SQLITE] Temp DB cleanup note:', cleanErr ? cleanErr.message : cleanErr);
      }
    }
  }

  _saveQueue = _saveQueue.then(performExportAndWrite, performExportAndWrite);
  return _saveQueue;
}

// Execute a read-only SELECT query safely against a sql.js database instance
export function executeReadOnlySelect(db, sqlQuery, params) {
  if (!db) {
    return [];
  }
  var trimmed = String(sqlQuery || '').trim();
  if (!trimmed.toLowerCase().startsWith('select')) {
    throw new Error('Only read-only SELECT queries are allowed on the project database.');
  }
  try {
    db.run('PRAGMA query_only = ON');
    var stmt = db.prepare(trimmed);
    if (params && params.length) {
      stmt.bind(params);
    }
    var results = [];
    try {
      while (stmt.step()) {
        results.push(stmt.getAsObject());
      }
    } finally {
      stmt.free();
    }
    return results;
  } catch (err) {
    throw new Error('SQL execution failed: ' + err.message);
  } finally {
    try {
      db.run('PRAGMA query_only = OFF');
    } catch (pragmaErr) {
      console.debug('[REPO:SQLITE] Failed to restore PRAGMA query_only:', pragmaErr ? pragmaErr.message : pragmaErr);
    }
  }
}
