// ==========================================
// CHECKPOINT PERSISTENCE REPOSITORY (DISK SNAPSHOTS + SQLITE METADATA)
// ==========================================

import * as fs from 'node:fs';
import * as pa from 'node:path';

var _fallbackCheckpoints = {};
var SNAP_REF_PREFIX = '__CP_FILE__:';

function compareCheckpointCreatedAt(a, b) {
  return (b.created_at || 0) - (a.created_at || 0);
}

function sanitizeCheckpointFileName(cpId) {
  return String(cpId || '').replace(/[^a-zA-Z0-9._-]/g, '_') + '.snap';
}

function resolveSnapDir(storageDir) {
  if (!storageDir) return null;
  return pa.join(String(storageDir), 'checkpoints');
}

function resolveSafeSnapPath(snapDir, fileName) {
  if (!snapDir || !fileName) return null;
  var rootResolved = pa.resolve(snapDir);
  var targetResolved = pa.resolve(snapDir, fileName);
  if (!targetResolved.startsWith(rootResolved + pa.sep)) {
    return null;
  }
  return targetResolved;
}

function writeCheckpointSnapshotFile(storageDir, cpId, contentText) {
  var snapDir = resolveSnapDir(storageDir);
  if (!snapDir || !cpId) return null;
  var fileName = sanitizeCheckpointFileName(cpId);
  var finalPath = resolveSafeSnapPath(snapDir, fileName);
  if (!finalPath) return null;
  fs.mkdirSync(snapDir, { recursive: true });
  var tmpPath = finalPath + '.tmp.' + process.pid + '.' + Date.now();
  try {
    fs.writeFileSync(tmpPath, String(contentText), 'utf8');
    fs.renameSync(tmpPath, finalPath);
    return SNAP_REF_PREFIX + fileName;
  } catch (writeErr) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (cleanErr) {
      console.debug('[REPO:CHECKPOINT] Temp snap cleanup skipped:', cleanErr ? cleanErr.message : cleanErr);
    }
    console.warn('[REPO:CHECKPOINT] Failed writing external checkpoint snapshot, keeping inline:', writeErr ? writeErr.message : writeErr);
    return null;
  }
}

export function deleteCheckpointSnapshotFile(storageDir, cpId, storedContentOrRef) {
  var snapDir = resolveSnapDir(storageDir);
  if (!snapDir) return;
  var fileName = (typeof storedContentOrRef === 'string' && storedContentOrRef.startsWith(SNAP_REF_PREFIX))
    ? storedContentOrRef.slice(SNAP_REF_PREFIX.length)
    : sanitizeCheckpointFileName(cpId);
  var snapPath = resolveSafeSnapPath(snapDir, fileName);
  if (!snapPath) return;
  try {
    fs.unlinkSync(snapPath);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      console.warn('[REPO:CHECKPOINT] Failed deleting snapshot file:', err.message);
    }
  }
}

function hydrateCheckpointRow(row, storageDir) {
  if (!row || typeof row !== 'object') return row;
  var copy = Object.assign({}, row);
  if (typeof copy.content === 'string' && copy.content.startsWith(SNAP_REF_PREFIX)) {
    var snapDir = resolveSnapDir(storageDir);
    var fileName = copy.content.slice(SNAP_REF_PREFIX.length);
    var snapPath = resolveSafeSnapPath(snapDir, fileName);
    if (snapPath && fs.existsSync(snapPath)) {
      try {
        copy.content = fs.readFileSync(snapPath, 'utf8');
      } catch (readErr) {
        console.warn('[REPO:CHECKPOINT] Failed reading snapshot file:', readErr ? readErr.message : readErr);
        copy.content = '';
      }
    } else {
      copy.content = '';
    }
  }
  return copy;
}

// Spill any legacy inline checkpoints.content blobs out to <storageDir>/checkpoints/ so WASM RAM stays small
export function spillInlineCheckpointsToDisk(db, storageDir) {
  if (!db || !storageDir) return 0;
  var spilled = 0;
  try {
    var stmt = db.prepare("SELECT id, content FROM checkpoints WHERE length(content) > 0 AND content NOT LIKE '__CP_FILE__:%'");
    var rows = [];
    try {
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
    } finally {
      stmt.free();
    }
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var refVal = writeCheckpointSnapshotFile(storageDir, r.id, r.content);
      if (refVal) {
        db.run('UPDATE checkpoints SET content = ? WHERE id = ?', [refVal, r.id]);
        spilled += 1;
      }
    }
  } catch (spillErr) {
    console.warn('[REPO:CHECKPOINT] Legacy checkpoint spill skipped:', spillErr ? spillErr.message : spillErr);
  }
  return spilled;
}

// Persist a file/directory checkpoint to SQLite (body on disk when storageDir is available) and fallback map
export function insertCheckpointRecord(db, ready, cp, onPersistFn, storageDir) {
  if (!cp || !cp.id) {
    return;
  }
  var normPath = String(cp.file_path || '').replace(/\\/g, '/');
  var existedVal = cp.existed !== undefined ? (Number(cp.existed) === 1 || cp.existed === true ? 1 : 0) : 1;
  var isDirVal = cp.is_dir ? 1 : 0;
  var extraDataVal = cp.extra_data || '';
  var agentIdVal = cp.agent_id || cp.agentId || null;
  var rawContent = cp.content || '';
  var storedContent = rawContent;
  if (rawContent && storageDir) {
    var externalRef = writeCheckpointSnapshotFile(storageDir, cp.id, rawContent);
    if (externalRef) {
      storedContent = externalRef;
    }
  }

  _fallbackCheckpoints[cp.id] = {
    id: cp.id,
    file_path: normPath,
    content: storedContent,
    created_at: cp.created_at || Date.now(),
    session_id: cp.session_id || '',
    label: cp.label || '',
    existed: existedVal,
    is_dir: isDirVal,
    extra_data: extraDataVal,
    agent_id: agentIdVal,
    agentId: agentIdVal
  };

  if (!db || !ready) {
    return;
  }
  try {
    var stmt = db.prepare(`
      INSERT OR REPLACE INTO checkpoints (id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.bind([cp.id, normPath, storedContent, cp.created_at || Date.now(), cp.session_id || '', cp.label || '', existedVal, isDirVal, extraDataVal, agentIdVal]);
    stmt.step();
    stmt.free();
    if (typeof onPersistFn === 'function') {
      onPersistFn();
    }
  } catch (err) {
    console.error('[REPO:CHECKPOINT] Failed to insert checkpoint into SQLite DB:', err.message);
  }
}

// Query checkpoints by agent ID and optional session ID
export function findCheckpointsByAgent(db, ready, agentId, sessionId, storageDir) {
  if (!agentId) {
    return [];
  }
  var results = [];
  if (db && ready) {
    try {
      var sql = 'SELECT * FROM checkpoints WHERE agent_id = ?';
      var params = [agentId];
      if (sessionId) {
        sql += ' AND session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC';
      var stmt = db.prepare(sql);
      stmt.bind(params);
      try {
        while (stmt.step()) {
          var row = hydrateCheckpointRow(stmt.getAsObject(), storageDir);
          row.agentId = row.agent_id;
          results.push(row);
        }
      } finally {
        stmt.free();
      }
      return results;
    } catch (err) {
      console.debug('[REPO:CHECKPOINT] Agent checkpoint fallback:', err ? err.message : err);
    }
  }
  for (var id in _fallbackCheckpoints) {
    var cp = _fallbackCheckpoints[id];
    if ((cp.agent_id === agentId || cp.agentId === agentId) && (!sessionId || cp.session_id === sessionId)) {
      var hydratedFallback = hydrateCheckpointRow(cp, storageDir);
      hydratedFallback.agentId = hydratedFallback.agentId || hydratedFallback.agent_id;
      results.push(hydratedFallback);
    }
  }
  return results.sort(compareCheckpointCreatedAt);
}

// Query checkpoints for an exact canonical relative path and optional session
export function findCheckpointsByPath(db, ready, filePath, sessionId, storageDir) {
  if (!filePath) {
    return [];
  }
  var normPath = String(filePath).replace(/\\/g, '/');
  var results = [];
  var seenIds = {};

  if (db && ready) {
    try {
      var sql = 'SELECT * FROM checkpoints WHERE file_path = ?';
      var params = [normPath];
      if (sessionId) {
        sql += ' AND session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC';
      var stmt = db.prepare(sql);
      stmt.bind(params);
      try {
        while (stmt.step()) {
          var row = hydrateCheckpointRow(stmt.getAsObject(), storageDir);
          seenIds[row.id] = true;
          results.push(row);
        }
      } finally {
        stmt.free();
      }
    } catch (err) {
      console.debug('[REPO:CHECKPOINT] Path checkpoint fallback:', err ? err.message : err);
    }
  }

  for (var fId in _fallbackCheckpoints) {
    if (!seenIds[fId]) {
      var item = _fallbackCheckpoints[fId];
      var itemNorm = String(item.file_path || '').replace(/\\/g, '/');
      if (itemNorm === normPath && (!sessionId || item.session_id === sessionId)) {
        results.push(hydrateCheckpointRow(item, storageDir));
      }
    }
  }

  return results.sort(compareCheckpointCreatedAt);
}

// Look up a single checkpoint record by primary key ID
export function findCheckpointById(db, ready, id, storageDir) {
  if (!id) {
    return null;
  }
  if (db && ready) {
    try {
      var stmt = db.prepare('SELECT * FROM checkpoints WHERE id = ?');
      stmt.bind([id]);
      try {
        if (stmt.step()) {
          return hydrateCheckpointRow(stmt.getAsObject(), storageDir);
        }
      } finally {
        stmt.free();
      }
    } catch (err) {
      console.debug('[REPO:CHECKPOINT] ID lookup fallback:', err ? err.message : err);
    }
  }
  return _fallbackCheckpoints[id] ? hydrateCheckpointRow(_fallbackCheckpoints[id], storageDir) : null;
}

// Return the fallback checkpoint store reference for session/delete operations
export function getFallbackCheckpointMap() {
  return _fallbackCheckpoints;
}

// Query most recent checkpoints across all files, optionally scoped by session
export function findRecentCheckpoints(db, ready, limit, sessionId, storageDir) {
  var maxLimit = limit || 50;
  var results = [];
  var seenIds = {};

  if (db && ready) {
    try {
      var sql = 'SELECT * FROM checkpoints';
      var params = [];
      if (sessionId) {
        sql += ' WHERE session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC LIMIT ?';
      params.push(maxLimit);
      var stmt = db.prepare(sql);
      stmt.bind(params);
      try {
        while (stmt.step()) {
          var row = hydrateCheckpointRow(stmt.getAsObject(), storageDir);
          seenIds[row.id] = true;
          results.push(row);
        }
      } finally {
        stmt.free();
      }
    } catch (err) {
      console.debug('[REPO:CHECKPOINT] Recent checkpoint fallback:', err ? err.message : err);
    }
  }

  for (var fId in _fallbackCheckpoints) {
    if (!seenIds[fId]) {
      var item = _fallbackCheckpoints[fId];
      if (!sessionId || item.session_id === sessionId) {
        results.push(hydrateCheckpointRow(item, storageDir));
      }
    }
  }

  results.sort(compareCheckpointCreatedAt);
  return results.slice(0, maxLimit);
}

// Delete a single checkpoint record by ID (and remove any external snapshot file)
export function deleteCheckpointRecord(db, ready, id, onPersistFn, storageDir) {
  if (!id) {
    return;
  }
  var prevFallback = _fallbackCheckpoints[id];
  delete _fallbackCheckpoints[id];
  var refHint = prevFallback ? prevFallback.content : '';
  if (db && ready && !refHint) {
    try {
      var stmt = db.prepare('SELECT content FROM checkpoints WHERE id = ?');
      stmt.bind([id]);
      try {
        if (stmt.step()) {
          refHint = stmt.getAsObject().content || '';
        }
      } finally {
        stmt.free();
      }
    } catch (lookErr) {
      console.debug('[REPO:CHECKPOINT] Snapshot delete ref lookup skipped:', lookErr ? lookErr.message : lookErr);
    }
  }
  deleteCheckpointSnapshotFile(storageDir, id, refHint);

  if (!db || !ready) {
    return;
  }
  try {
    db.run('DELETE FROM checkpoints WHERE id = ?', [id]);
    if (typeof onPersistFn === 'function') {
      onPersistFn();
    }
  } catch (err) {
    console.debug('[REPO:CHECKPOINT] Delete checkpoint fallback:', err ? err.message : err);
  }
}

// Delete all checkpoints belonging to a chat session (and unlink associated snapshot files)
export function deleteCheckpointRecordsBySession(db, ready, sessionId, onPersistFn, storageDir) {
  if (!sessionId) {
    return;
  }
  for (var fId in _fallbackCheckpoints) {
    if (_fallbackCheckpoints[fId] && _fallbackCheckpoints[fId].session_id === sessionId) {
      deleteCheckpointSnapshotFile(storageDir, fId, _fallbackCheckpoints[fId].content);
      delete _fallbackCheckpoints[fId];
    }
  }
  if (!db || !ready) {
    return;
  }
  try {
    var stmt = db.prepare('SELECT id, content FROM checkpoints WHERE session_id = ?');
    stmt.bind([sessionId]);
    try {
      while (stmt.step()) {
        var r = stmt.getAsObject();
        deleteCheckpointSnapshotFile(storageDir, r.id, r.content);
      }
    } finally {
      stmt.free();
    }
    db.run('DELETE FROM checkpoints WHERE session_id = ?', [sessionId]);
    if (typeof onPersistFn === 'function') {
      onPersistFn();
    }
  } catch (err) {
    console.debug('[REPO:CHECKPOINT] Session checkpoint delete fallback:', err ? err.message : err);
  }
}

// Count total checkpoints stored in SQLite
export function readCheckpointStats(db, ready) {
  if (!db || !ready) {
    return { total: 0 };
  }
  try {
    var res = db.exec('SELECT COUNT(*) as cnt FROM checkpoints');
    var total = res.length && res[0].values.length ? Number(res[0].values[0][0]) : 0;
    return { total: total };
  } catch (err) {
    console.debug('[REPO:CHECKPOINT] Stats fallback:', err ? err.message : err);
    return { total: 0 };
  }
}
