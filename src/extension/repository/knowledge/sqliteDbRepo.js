// ==========================================
// SQLITE DATABASE FILE AND QUERY REPOSITORY
// ==========================================

import * as fs from 'fs/promises';

var _saveQueue = Promise.resolve();

// Serialize SQLite binary exports and disk writes onto one sequential promise queue
export function enqueueDbFileWrite(db, dbPath) {
  if (!db || !dbPath) {
    return Promise.resolve();
  }

  async function performExportAndWrite() {
    if (!db || !dbPath) {
      return;
    }
    try {
      var data = db.export();
      try {
        await fs.writeFile(dbPath, Buffer.from(data));
      } catch (writeErr) {
        console.error('[REPO:SQLITE] Failed to save project DB:', writeErr.message);
      }
    } catch (exportErr) {
      console.error('[REPO:SQLITE] Failed to export project DB:', exportErr.message);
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
