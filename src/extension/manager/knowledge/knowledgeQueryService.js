// knowledgeQueryService.js
// Queries indexed files, chunks, settings, stats, and read-only SQL views against project index.db.
// Pure functions, traditional function declarations only.

import * as sd from '../../repository/knowledge/sqliteDbRepo.js';
import * as kd from './knowledgeDbState.js';

// ==========================================
// KNOWLEDGE BASE QUERIES & METADATA
// ==========================================

function sortFilesByScore(a, b) {
  return (b.score || 0) - (a.score || 0);
}

export function getStats() {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return { ready: false, tables: {} };
  try {
    var ALLOWED_TABLES = ['files', 'chunks', 'symbols', 'checkpoints', 'metadata'];
    var tables = {};
    for (var i = 0; i < ALLOWED_TABLES.length; i++) {
      var tName = ALLOWED_TABLES[i];
      try {
        var countStmt = st.projectDb.exec('SELECT COUNT(*) FROM ' + tName);
        tables[tName] = (countStmt.length && countStmt[0].values && countStmt[0].values.length) ? countStmt[0].values[0][0] : 0;
      } catch (cntErr) {
        console.debug('[PK] Table count fallback:', cntErr ? cntErr.message : cntErr);
        tables[tName] = 0;
      }
    }
    return { ready: true, tables: tables, workspace: st.workspace };
  } catch (e) {
    return { ready: false, error: e.message };
  }
}

export function searchFiles(query) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !query) return [];
  try {
    var like = '%' + query + '%';
    var stmt = st.projectDb.prepare('SELECT path, language, size, last_modified FROM files WHERE path LIKE ? OR path LIKE ? LIMIT 50');
    stmt.bind([like, like]);
    var results = [];
    try {
      while (stmt.step()) {
        var row = stmt.getAsObject();
        row.score = row.path && row.path.toLowerCase().includes(query.toLowerCase()) ? 10 : 0;
        results.push(row);
      }
    } finally {
      stmt.free();
    }
    results.sort(sortFilesByScore);
    return results;
  } catch (e) {
    console.error('[PK] searchFiles error:', e.message);
    return [];
  }
}

export function getFile(relPath) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !relPath) return null;
  try {
    var stmt = st.projectDb.prepare('SELECT * FROM files WHERE path = ?');
    stmt.bind([relPath]);
    if (stmt.step()) {
      var row = stmt.getAsObject();
      stmt.free();
      return row;
    }
    stmt.free();
    return null;
  } catch (e) {
    console.debug('[PK] getFile skipped:', e ? e.message : e);
    return null;
  }
}

export function getProjectMetadata() {
  var st = kd.getKnowledgeState();
  if (!st.workspace) return null;
  var stats = getStats();
  return {
    name: st.projectName,
    path: st.workspace,
    fileCount: stats.tables && stats.tables.files ? stats.tables.files : 0,
    ready: st.ready
  };
}

export function setSetting(key, value) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return;
  try {
    var stmt = st.projectDb.prepare('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)');
    stmt.bind([key, typeof value === 'string' ? value : JSON.stringify(value)]);
    stmt.step();
    stmt.free();
    kd.saveProjectDb();
  } catch (setErr) {
    console.debug('[PK] setSetting fallback:', setErr ? setErr.message : setErr);
  }
}

export function getSetting(key) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return null;
  try {
    var stmt = st.projectDb.prepare('SELECT value FROM metadata WHERE key = ?');
    stmt.bind([key]);
    if (stmt.step()) {
      var v = stmt.getAsObject().value;
      stmt.free();
      // Plain project labels share this column with serialized metadata.
      if (typeof v === 'string' && !/^(?:[{"\[]|true$|false$|null$|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$)/i.test(v.trim())) return v;
      try {
        return JSON.parse(v);
      } catch (jsonErr) {
        console.debug('[PK] Setting value returned raw string:', jsonErr ? jsonErr.message : jsonErr);
        return v;
      }
    }
    stmt.free();
    return null;
  } catch (getErr) {
    console.debug('[PK] getSetting skipped:', getErr ? getErr.message : getErr);
    return null;
  }
}

export function getIndexStatus() {
  var st = kd.getKnowledgeState();
  if (!st.ready || !st.projectDb) return { ready: false, indexed: false };
  try {
    var escapedWs = (st.workspace || '').replace(/'/g, "''");
    var res = st.registryDb.exec("SELECT index_status FROM registry WHERE workspace_path = '" + escapedWs + "'");
    var status = (res && res.length && res[0].values && res[0].values.length) ? res[0].values[0][0] : 'pending';
    return { ready: st.ready, indexed: status === 'ready' };
  } catch (statErr) {
    console.debug('[PK] getIndexStatus skipped:', statErr ? statErr.message : statErr);
    return { ready: st.ready, indexed: false };
  }
}

export function searchByGlob(likePattern, subDir) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !likePattern) return [];
  try {
    var sql = 'SELECT path FROM files WHERE path LIKE ?';
    var params = [likePattern];
    if (subDir) {
      sql += ' AND (path LIKE ? OR path LIKE ?)';
      params.push(subDir + '/%', subDir + '\\%');
    }
    sql += ' LIMIT 200';
    var stmt = st.projectDb.prepare(sql);
    stmt.bind(params);
    var results = [];
    try {
      while (stmt.step()) results.push(stmt.getAsObject().path);
    } finally {
      stmt.free();
    }
    return results;
  } catch (e) {
    console.error('[PK] searchByGlob error:', e.message);
    return [];
  }
}

// Search indexed symbols by name prefix/substring and return matching file paths
export function searchSymbols(query) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready || !query) return [];
  try {
    var like = '%' + String(query) + '%';
    var stmt = st.projectDb.prepare('SELECT DISTINCT f.path, s.name, s.type, s.line FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.name LIKE ? LIMIT 30');
    stmt.bind([like]);
    var results = [];
    try {
      while (stmt.step()) {
        results.push(stmt.getAsObject());
      }
    } finally {
      stmt.free();
    }
    return results;
  } catch (e) {
    console.debug('[PK] searchSymbols skipped:', e ? e.message : e);
    return [];
  }
}

// Content chunks are no longer persisted in index.db; preserve API and return empty array
export function searchChunks(query) {
  if (!query) return [];
  return [];
}

export function getAllPaths() {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return [];
  try {
    var res = st.projectDb.exec('SELECT path FROM files ORDER BY path');
    if (!res.length) return [];
    var values = res[0].values;
    var paths = [];
    for (var i = 0; i < values.length; i++) paths.push(values[i][0]);
    return paths;
  } catch (e) {
    console.debug('[PK] getAllPaths skipped:', e ? e.message : e);
    return [];
  }
}

export function isIndexed(relPath, currentHash, currentModified) {
  var existing = getFile(relPath);
  if (!existing) return false;
  if (currentHash && existing.hash !== currentHash) return false;
  if (currentModified && existing.last_modified !== currentModified) return false;
  return true;
}

export function queryProjectDb(sqlQuery, params) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return [];
  return sd.executeReadOnlySelect(st.projectDb, sqlQuery, params);
}
