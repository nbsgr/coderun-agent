// ==========================================
// CHECKPOINT PERSISTENCE REPOSITORY
// ==========================================

var _fallbackCheckpoints = {};

function compareCheckpointCreatedAt(a, b) {
  return (b.created_at || 0) - (a.created_at || 0);
}

// Persist a file/directory checkpoint to SQLite and in-memory fallback map
export function insertCheckpointRecord(db, ready, cp, onPersistFn) {
  if (!cp || !cp.id) {
    return;
  }
  var normPath = String(cp.file_path || '').replace(/\\/g, '/');
  var existedVal = cp.existed !== undefined ? (Number(cp.existed) === 1 || cp.existed === true ? 1 : 0) : 1;
  var isDirVal = cp.is_dir ? 1 : 0;
  var extraDataVal = cp.extra_data || '';
  var agentIdVal = cp.agent_id || cp.agentId || null;

  _fallbackCheckpoints[cp.id] = {
    id: cp.id,
    file_path: normPath,
    content: cp.content || '',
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
    stmt.bind([cp.id, normPath, cp.content || '', cp.created_at || Date.now(), cp.session_id || '', cp.label || '', existedVal, isDirVal, extraDataVal, agentIdVal]);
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
export function findCheckpointsByAgent(db, ready, agentId, sessionId) {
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
          var row = stmt.getAsObject();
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
      cp.agentId = cp.agentId || cp.agent_id;
      results.push(cp);
    }
  }
  return results.sort(compareCheckpointCreatedAt);
}

// Query checkpoints for an exact canonical relative path and optional session
export function findCheckpointsByPath(db, ready, filePath, sessionId) {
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
          var row = stmt.getAsObject();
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
        results.push(item);
      }
    }
  }

  return results.sort(compareCheckpointCreatedAt);
}

// Look up a single checkpoint record by primary key ID
export function findCheckpointById(db, ready, id) {
  if (!id) {
    return null;
  }
  if (db && ready) {
    try {
      var stmt = db.prepare('SELECT * FROM checkpoints WHERE id = ?');
      stmt.bind([id]);
      try {
        if (stmt.step()) {
          return stmt.getAsObject();
        }
      } finally {
        stmt.free();
      }
    } catch (err) {
      console.debug('[REPO:CHECKPOINT] ID lookup fallback:', err ? err.message : err);
    }
  }
  return _fallbackCheckpoints[id] || null;
}

// Return the fallback checkpoint store reference for session/delete operations
export function getFallbackCheckpointMap() {
  return _fallbackCheckpoints;
}

// Query most recent checkpoints across all files, optionally scoped by session
export function findRecentCheckpoints(db, ready, limit, sessionId) {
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
          var row = stmt.getAsObject();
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
        results.push(item);
      }
    }
  }

  results.sort(compareCheckpointCreatedAt);
  return results.slice(0, maxLimit);
}

// Delete a single checkpoint record by ID
export function deleteCheckpointRecord(db, ready, id, onPersistFn) {
  if (!id) {
    return;
  }
  delete _fallbackCheckpoints[id];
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

// Delete all checkpoints belonging to a chat session
export function deleteCheckpointRecordsBySession(db, ready, sessionId, onPersistFn) {
  if (!sessionId) {
    return;
  }
  for (var fId in _fallbackCheckpoints) {
    if (_fallbackCheckpoints[fId] && _fallbackCheckpoints[fId].session_id === sessionId) {
      delete _fallbackCheckpoints[fId];
    }
  }
  if (!db || !ready) {
    return;
  }
  try {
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
