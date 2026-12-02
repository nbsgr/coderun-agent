// projectKnowledge.js — Persistent SQLite Project Knowledge Base
// Uses globalStorageUri for storage — NEVER writes inside the workspace.
//
// Storage layout:
//   <globalStorageUri>/
//     registry.db          ← maps workspaces → project databases
//     projects/
//       <Name_Hash>/
//         index.db          ← per-project file index + chunks + metadata
//
// Only Phase-1 tables are created: files, chunks, metadata.
// Stubs for future phases (memory, timeline, deps) return empty/no-op.
//
// This file replaces the .coderun-based projectKnowledge.js.

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as crypto from 'crypto';
import initSqlJs from 'sql.js';
import { parseSymbols } from './symbolParser.js';

// ── Internal state ───────────────────────────────────────────
var _SQL = null;             // sql.js init result
var _registryDb = null;      // sql.js Database for registry.db
var _registryPath = null;    // full path to registry.db
var _projectDb = null;       // sql.js Database for current project's index.db
var _projectDbPath = null;   // full path to current project's index.db

var _globalStorage = null;   // globalStorageUri.fsPath
var _workspace = null;       // workspace root absolute path
var _workspaceHash = null;   // hex digest of _workspace
var _projectName = null;     // path.basename(_workspace)
var _projectFolder = null;   // relative folder name: Name_Hash
var _projectDir = null;      // full path to projects/Name_Hash/

var _ready = false;
var _dbReady = false;
var _indexReady = false;
var _indexing = false;
var _pendingWatcherFiles = {};
var _fileWatcher = null;
var _disposables = [];
var _saveTimer = null;
var _indexWriteQueue = Promise.resolve();

var _REGISTRY_VERSION = 1;
var _INDEX_DB_VERSION = 2;

export function isDbReady() {
  return _dbReady;
}

export function isIndexReady() {
  return _indexReady;
}

// ========================================================
// PUBLIC API
// ========================================================

/**
 * Initialize the project knowledge base.
 * Call once from extension activate().
 * Creates/opens registry.db, locates or creates project index.db,
 * starts file watcher, begins incremental workspace indexing.
 */
export async function initialize(context) {
  if (_ready) return;

  var folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) {
    console.log('[PK] No workspace folder open — skipping');
    return;
  }
  _workspace = folders[0].uri.fsPath;
  _projectName = path.basename(_workspace);

  _globalStorage = context.globalStorageUri.fsPath;
  try { await fs.mkdir(_globalStorage, { recursive: true }); } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  _workspaceHash = crypto.createHash('sha256').update(_workspace).digest('hex').substring(0, 8).toUpperCase();
  _projectFolder = _projectName + '_' + _workspaceHash;
  _projectDir = path.join(_globalStorage, 'projects', _projectFolder);
  _projectDbPath = path.join(_projectDir, 'index.db');

  _SQL = await initSqlJs();
  console.log('[PK] sql.js initialized');

  _registryPath = path.join(_globalStorage, 'registry.db');
  await openRegistry();
  await registerWorkspace();
  await openProjectDb();
  setupWatcher();
  indexWorkspace();

  _ready = true;
  console.log('[PK] Ready — project:', _projectFolder, 'at', _projectDbPath);
}

/**
 * Get knowledge base stats.
 */
export function getStats() {
  if (!_projectDb || !_ready) return { ready: false, tables: {} };
  try {
    var ALLOWED_TABLES = ['files', 'chunks', 'symbols', 'checkpoints', 'metadata'];
    var tables = {};
    for (var i = 0; i < ALLOWED_TABLES.length; i++) {
      var tName = ALLOWED_TABLES[i];
      try {
        var countStmt = _projectDb.exec('SELECT COUNT(*) FROM ' + tName);
        tables[tName] = (countStmt.length && countStmt[0].values && countStmt[0].values.length) ? countStmt[0].values[0][0] : 0;
      } catch (_) {
        tables[tName] = 0;
      }
    }
    return { ready: true, tables: tables, workspace: _workspace };
  } catch (e) {
    return { ready: false, error: e.message };
  }
}

function sortFilesByScore(a, b) {
  return (b.score || 0) - (a.score || 0);
}

/**
 * Search indexed files by name or path.
 * Simple LIKE-based search.
 * Returns array of { path, language, size, last_modified }.
 */
export function searchFiles(query) {
  if (!_projectDb || !_ready || !query) return [];
  try {
    var like = '%' + query + '%';
    var stmt = _projectDb.prepare(
      'SELECT path, language, size, last_modified FROM files WHERE path LIKE ? OR path LIKE ? LIMIT 50'
    );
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

/**
 * Get a single file's indexed metadata.
 */
export function getFile(relPath) {
  if (!_projectDb || !_ready || !relPath) return null;
  try {
    var stmt = _projectDb.prepare('SELECT * FROM files WHERE path = ?');
    stmt.bind([relPath]);
    if (stmt.step()) {
      var row = stmt.getAsObject();
      stmt.free();
      return row;
    }
    stmt.free();
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * Get formatted project metadata for prompt context.
 */
export function getProjectMetadata() {
  if (!_workspace) return null;
  var stats = getStats();
  return {
    name: _projectName,
    path: _workspace,
    fileCount: stats.tables && stats.tables.files ? stats.tables.files : 0,
    ready: _ready
  };
}

// ═══════════════════════════════════════════════════════════
// PLANNING API — DELETED (Plans/Todos are stored in VS Code workspaceState)
// ═══════════════════════════════════════════════════════════

var _fallbackCheckpoints = {};

function compareCheckpointCreatedAt(a, b) {
  return (b.created_at || 0) - (a.created_at || 0);
}

export function addCheckpoint(cp) {
  if (!cp || !cp.id) return;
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

  if (!_projectDb || !_ready) return;
  try {
    var stmt = _projectDb.prepare(`
      INSERT OR REPLACE INTO checkpoints (id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.bind([cp.id, normPath, cp.content || '', cp.created_at || Date.now(), cp.session_id || '', cp.label || '', existedVal, isDirVal, extraDataVal, agentIdVal]);
    stmt.step();
    stmt.free();
    saveProjectDb();
  } catch (err) {
    console.error('[PK] Failed to insert checkpoint into SQLite DB:', err.message);
  }
}

export function getCheckpointsByAgent(agentId, sessionId) {
  if (!agentId) return [];
  var results = [];
  if (_projectDb && _ready) {
    try {
      var sql = 'SELECT * FROM checkpoints WHERE agent_id = ?';
      var params = [agentId];
      if (sessionId) {
        sql += ' AND session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC';
      var stmt = _projectDb.prepare(sql);
      stmt.bind(params);
      while (stmt.step()) {
        var row = stmt.getAsObject();
        row.agentId = row.agent_id;
        results.push(row);
      }
      stmt.free();
      return results;
    } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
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

/**
 * Get checkpoints for a specific file, most recent first.
 * Strictly uses exact canonical relative path matching (no basename collision).
 */
export function getCheckpoints(filePath, sessionId) {
  if (!filePath) return [];
  var normPath = String(filePath).replace(/\\/g, '/');
  var results = [];
  var seenIds = {};

  if (_projectDb && _ready) {
    try {
      var sql = 'SELECT * FROM checkpoints WHERE file_path = ?';
      var params = [normPath];
      if (sessionId) {
        sql += ' AND session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC';
      var stmt = _projectDb.prepare(sql);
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
    } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }

  for (var fId in _fallbackCheckpoints) {
    if (!seenIds[fId]) {
      var item = _fallbackCheckpoints[fId];
      var itemNorm = String(item.file_path || '').replace(/\\/g, '/');
      if (itemNorm === normPath) {
        if (!sessionId || item.session_id === sessionId) {
          results.push(item);
        }
      }
    }
  }

  results.sort(compareCheckpointCreatedAt);
  return results;
}

/**
 * Get checkpoint by primary key ID.
 */
export function getCheckpointById(id) {
  if (!id) return null;
  if (_projectDb && _ready) {
    try {
      var stmt = _projectDb.prepare('SELECT * FROM checkpoints WHERE id = ?');
      stmt.bind([id]);
      try {
        if (stmt.step()) {
          return stmt.getAsObject();
        }
      } finally {
        stmt.free();
      }
    } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }
  if (_fallbackCheckpoints[id]) {
    return _fallbackCheckpoints[id];
  }
  return null;
}

/**
 * Get most recent checkpoints across all files.
 */
export function getRecentCheckpoints(sessionId, limit) {
  limit = limit || 10;
  var results = [];
  var seenIds = {};

  if (_projectDb && _ready) {
    try {
      var sql = 'SELECT * FROM checkpoints';
      var params = [];
      if (sessionId) {
        sql += ' WHERE session_id = ?';
        params.push(sessionId);
      }
      sql += ' ORDER BY created_at DESC LIMIT ?';
      params.push(limit);
      var stmt = _projectDb.prepare(sql);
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
    } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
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
  return results.slice(0, limit);
}

/**
 * Delete a specific checkpoint by ID.
 */
export function deleteCheckpoint(id) {
  if (!id) return;
  delete _fallbackCheckpoints[id];
  if (!_projectDb || !_ready) return;
  try {
    _projectDb.run('DELETE FROM checkpoints WHERE id = ?', [id]);
    saveProjectDb();
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
}

/**
 * Delete all checkpoints for a session.
 */
export function deleteCheckpointsBySession(sessionId) {
  if (!sessionId) return;
  for (var fId in _fallbackCheckpoints) {
    if (_fallbackCheckpoints[fId] && _fallbackCheckpoints[fId].session_id === sessionId) {
      delete _fallbackCheckpoints[fId];
    }
  }
  if (!_projectDb || !_ready) return;
  try {
    _projectDb.run('DELETE FROM checkpoints WHERE session_id = ?', [sessionId]);
    saveProjectDb();
  } catch (delCpErr) {
    console.debug('[PK] deleteCheckpointsBySession fallback:', delCpErr ? delCpErr.message : delCpErr);
  }
}

/**
 * Get total checkpoint count.
 */
export function getCheckpointStats() {
  if (!_projectDb || !_ready) return { total: 0 };
  try {
    var stmt = _projectDb.exec('SELECT COUNT(*) as cnt FROM checkpoints');
    var total = stmt.length && stmt[0].values.length ? Number(stmt[0].values[0][0]) : 0;
    return { total: total };
  } catch (_) { return { total: 0 }; }
}

/**
 * Trim the oldest N checkpoints.
 */
export function trimOldestCheckpoints(count) {
  if (!_projectDb || !_ready || !count) return;
  try {
    _projectDb.run('DELETE FROM checkpoints WHERE id IN (SELECT id FROM checkpoints ORDER BY created_at ASC LIMIT ?)', [count]);
    saveProjectDb();
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
}

// ═══════════════════════════════════════════════════════════
// METADATA & SETTINGS (SQLite-backed)
// ═══════════════════════════════════════════════════════════

export function setSetting(key, value) {
  if (!_projectDb || !_ready) return;
  try {
    var stmt = _projectDb.prepare('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)');
    stmt.bind([key, typeof value === 'string' ? value : JSON.stringify(value)]);
    stmt.step();
    stmt.free();
    saveProjectDb();
  } catch (setErr) {
    console.debug('[PK] setSetting fallback:', setErr ? setErr.message : setErr);
  }
}
export function getSetting(key) {
  if (!_projectDb || !_ready) return null;
  try {
    var stmt = _projectDb.prepare('SELECT value FROM metadata WHERE key = ?');
    stmt.bind([key]);
    if (stmt.step()) {
      var v = stmt.getAsObject().value;
      stmt.free();
      try { return JSON.parse(v); } catch (_) { return v; }
    }
    stmt.free();
    return null;
  } catch (_) { return null; }
}

// ═══════════════════════════════════════════════════════════
// SEARCH API — consumed by searchManager.js
// ═══════════════════════════════════════════════════════════

/**
 * Get index status for the SearchManager.
 * Returns whether the index is ready and has been fully indexed at least once.
 */
export function getIndexStatus() {
  if (!_ready || !_projectDb) return { ready: false, indexed: false };
  try {
    var escapedWs = (_workspace || '').replace(/'/g, "''");
    var res = _registryDb.exec("SELECT index_status FROM registry WHERE workspace_path = '" + escapedWs + "'");
    var status = 'pending';
    if (res && res.length && res[0].values && res[0].values.length) {
      status = res[0].values[0][0];
    }
    return { ready: _ready, indexed: status === 'ready' };
  } catch (_) {
    return { ready: _ready, indexed: false };
  }
}

/**
 * Search files by SQL LIKE pattern on path.
 * Used by searchManager.searchFiles() when index is available.
 */
export function searchByGlob(likePattern, subDir) {
  if (!_projectDb || !_ready || !likePattern) return [];
  try {
    var sql = 'SELECT path FROM files WHERE path LIKE ?';
    var params = [likePattern];
    if (subDir) {
      sql += ' AND (path LIKE ? OR path LIKE ?)';
      params.push(subDir + '/%', subDir + '\\%');
    }
    sql += ' LIMIT 200';
    var stmt = _projectDb.prepare(sql);
    stmt.bind(params);
    var results = [];
    try {
      while (stmt.step()) {
      results.push(stmt.getAsObject().path);
    }
    } finally {
    stmt.free();
    }
    return results;
  } catch (e) {
    console.error('[PK] searchByGlob error:', e.message);
    return [];
  }
}

/**
 * Search file contents (chunks) for a query string.
 * Used by searchManager.searchContent() when index is available.
 * Returns array of { path, matches, snippet }.
 */
export function searchChunks(query) {
  if (!_projectDb || !_ready || !query) return [];
  try {
    var like = '%' + query + '%';
    var sql = `
      SELECT DISTINCT f.path, c.content
      FROM chunks c
      JOIN files f ON f.id = c.file_id
      WHERE c.content LIKE ?
      LIMIT 30
    `;
    var stmt = _projectDb.prepare(sql);
    stmt.bind([like]);
    var results = [];
    try {
      while (stmt.step()) {
      var row = stmt.getAsObject();
      var content = row.content || '';
      var idx = content.toLowerCase().indexOf(query.toLowerCase());
      var snippet = '';
      if (idx !== -1) {
        var start = Math.max(0, idx - 40);
        var end = Math.min(content.length, idx + query.length + 40);
        snippet = '...' + content.substring(start, end).replace(/\n/g, ' ') + '...';
      }
      results.push({
        path: row.path,
        matches: 1,
        snippet: snippet
      });
    }
    } finally {
    stmt.free();
    }
    return results;
  } catch (e) {
    console.error('[PK] searchChunks error:', e.message);
    return [];
  }
}

/**
 * Get all indexed file paths.
 */
export function getAllPaths() {
  if (!_projectDb || !_ready) return [];
  try {
    var stmt = _projectDb.exec('SELECT path FROM files ORDER BY path');
    if (!stmt.length) return [];
    var values = stmt[0].values;
    var paths = [];
    for (var i = 0; i < values.length; i++) {
      paths.push(values[i][0]);
    }
    return paths;
  } catch (_) { return []; }
}

/**
 * Check if a specific path is indexed and unchanged.
 */
export function isIndexed(relPath, currentHash, currentModified) {
  var existing = getFile(relPath);
  if (!existing) return false;
  if (currentHash && existing.hash !== currentHash) return false;
  if (currentModified && existing.last_modified !== currentModified) return false;
  return true;
}

// ═══════════════════════════════════════════════════════════
// FILE OPERATIONS
// ═══════════════════════════════════════════════════════════

export async function touchFile(relPath) {
  if (!_projectDb || !_ready) return;
  await indexSingleFile(relPath);
  saveProjectDb();
}

export async function reindexWorkspace() {
  if (!_projectDb || !_ready) return;
  try {
    _projectDb.run('DELETE FROM symbols');
    _projectDb.run('DELETE FROM chunks');
    _projectDb.run('DELETE FROM files');
    saveProjectDb();
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
  await indexWorkspace();
}

export function save() {
  saveProjectDb();
}

/**
 * Dispose (cleanup on deactivate).
 */
export async function dispose() {
  if (_saveTimer) {
    clearTimeout(_saveTimer);
    _saveTimer = null;
  }
  for (var tk in _indexingTimers) {
    clearTimeout(_indexingTimers[tk]);
  }
  _indexingTimers = {};
  await _indexWriteQueue;
  await saveProjectDbNow();
  await saveRegistry();
  for (var i = 0; i < _disposables.length; i++) {
    _disposables[i].dispose();
  }
  _disposables = [];
  if (_fileWatcher) { _fileWatcher.dispose(); _fileWatcher = null; }
  if (_projectDb) { _projectDb.close(); _projectDb = null; }
  if (_registryDb) { _registryDb.close(); _registryDb = null; }
  _ready = false;
  console.log('[PK] Disposed');
}

// ========================================================
// INTERNAL: Registry
// ========================================================

async function openRegistry() {
  try {
    if (existsSync(_registryPath)) {
      var buf = await fs.readFile(_registryPath);
      _registryDb = new _SQL.Database(buf);
    } else {
      _registryDb = new _SQL.Database();
    }
  } catch (e) {
    console.error('[PK] Registry error:', e.message);
    _registryDb = new _SQL.Database();
  }

  _registryDb.run('PRAGMA journal_mode=WAL');
  _registryDb.run('PRAGMA synchronous=NORMAL');
  _registryDb.run('PRAGMA foreign_keys=ON');
  _registryDb.run(`
    CREATE TABLE IF NOT EXISTS registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_path TEXT NOT NULL UNIQUE,
      workspace_name TEXT NOT NULL DEFAULT '',
      workspace_hash TEXT NOT NULL DEFAULT '',
      project_folder TEXT NOT NULL DEFAULT '',
      db_version INTEGER NOT NULL DEFAULT 1,
      first_indexed INTEGER NOT NULL DEFAULT 0,
      last_indexed INTEGER NOT NULL DEFAULT 0,
      last_opened INTEGER NOT NULL DEFAULT 0,
      index_status TEXT NOT NULL DEFAULT 'pending'
    )
  `);
  _registryDb.run(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    )
  `);
  var verStmt = _registryDb.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  verStmt.bind(['version', String(_REGISTRY_VERSION)]);
  verStmt.step();
  verStmt.free();

  saveRegistry();
  console.log('[PK] Registry opened:', _registryPath);
}

export function saveRegistry() {
  if (!_registryDb || !_registryPath) return Promise.resolve();

  async function performRegistryExportAndWrite() {
    if (!_registryDb || !_registryPath) return;
    try {
      var data = _registryDb.export();
      try {
        await fs.writeFile(_registryPath, Buffer.from(data));
      } catch (e) {
        console.error('[PK] Failed to save registry:', e.message);
      }
    } catch (e) {
      console.error('[PK] Failed to export registry:', e.message);
    }
  }

  _saveQueue = _saveQueue.then(performRegistryExportAndWrite, performRegistryExportAndWrite);
  return _saveQueue;
}

async function registerWorkspace() {
  if (!_registryDb || !_workspace || !_workspaceHash) return;

  var now = Date.now();
  var stmt = _registryDb.prepare(`
    INSERT INTO registry
      (workspace_path, workspace_name, workspace_hash, project_folder, db_version, first_indexed, last_opened)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_path) DO UPDATE SET
      workspace_name = excluded.workspace_name,
      workspace_hash = excluded.workspace_hash,
      project_folder = excluded.project_folder,
      db_version = excluded.db_version,
      last_opened = excluded.last_opened
  `);
  stmt.bind([_workspace, _projectName, _workspaceHash, _projectFolder, _INDEX_DB_VERSION, now, now]);
  stmt.step();
  stmt.free();
  saveRegistry();
}

// ========================================================
// INTERNAL: Project database
// ========================================================

async function openProjectDb() {
  try { await fs.mkdir(_projectDir, { recursive: true }); } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }

  try {
    if (existsSync(_projectDbPath)) {
      var buf = await fs.readFile(_projectDbPath);
      _projectDb = new _SQL.Database(buf);
      console.log('[PK] Loaded existing project database');
    } else {
      _projectDb = new _SQL.Database();
      console.log('[PK] Created new project database');
    }
  } catch (e) {
    console.error('[PK] Project DB error:', e.message);
    _projectDb = new _SQL.Database();
  }

  _projectDb.run('PRAGMA journal_mode=WAL');
  _projectDb.run('PRAGMA synchronous=NORMAL');
  _projectDb.run('PRAGMA foreign_keys=ON');

  _projectDb.run(`
    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE,
      language TEXT NOT NULL DEFAULT 'text',
      size INTEGER NOT NULL DEFAULT 0,
      hash TEXT NOT NULL DEFAULT '',
      last_modified TEXT NOT NULL DEFAULT '',
      last_indexed INTEGER NOT NULL DEFAULT 0
    )
  `);

  _projectDb.run(`
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL DEFAULT '',
      embedding BLOB DEFAULT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id)
    )
  `);

  _projectDb.run(`
    CREATE TABLE IF NOT EXISTS metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    )
  `);

  _projectDb.run(`
    CREATE TABLE IF NOT EXISTS checkpoints (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      session_id TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      existed INTEGER NOT NULL DEFAULT 1,
      is_dir INTEGER NOT NULL DEFAULT 0,
      extra_data TEXT NOT NULL DEFAULT '',
      agent_id TEXT DEFAULT NULL
    )
  `);

  try {
    var cols = _projectDb.exec("PRAGMA table_info(checkpoints)");
    var colMap = {};
    if (cols.length && cols[0].values) {
      for (var ci = 0; ci < cols[0].values.length; ci++) {
        colMap[cols[0].values[ci][1]] = true;
      }
    }
    if (!colMap['existed']) {
      _projectDb.run("ALTER TABLE checkpoints ADD COLUMN existed INTEGER NOT NULL DEFAULT 1");
    }
    if (!colMap['is_dir']) {
      _projectDb.run("ALTER TABLE checkpoints ADD COLUMN is_dir INTEGER NOT NULL DEFAULT 0");
    }
    if (!colMap['extra_data']) {
      _projectDb.run("ALTER TABLE checkpoints ADD COLUMN extra_data TEXT NOT NULL DEFAULT ''");
    }
    if (!colMap['agent_id']) {
      _projectDb.run("ALTER TABLE checkpoints ADD COLUMN agent_id TEXT DEFAULT NULL");
    }
  } catch (mErr) {
    console.error('[PK] Checkpoints migration error:', mErr.message);
  }

  _projectDb.run(`
    CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      line INTEGER NOT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id)
    )
  `);

  _projectDb.run('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)', ['db_version', String(_INDEX_DB_VERSION)]);

  saveProjectDbNow();
  console.log('[PK] Project database ready');
}

var _saveQueue = Promise.resolve();

function handleSaveTimeout() {
  _saveTimer = null;
  saveProjectDbNow();
}

export function saveProjectDb() {
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = setTimeout(handleSaveTimeout, 2000);
}

export function saveProjectDbNow() {
  if (!_projectDb || !_projectDbPath) return Promise.resolve();

  async function performExportAndWrite() {
    if (!_projectDb || !_projectDbPath) return;
    try {
      var data = _projectDb.export();
      try {
        await fs.writeFile(_projectDbPath, Buffer.from(data));
      } catch (e) {
        console.error('[PK] Failed to save project DB:', e.message);
      }
    } catch (e) {
      console.error('[PK] Failed to export project DB:', e.message);
    }
  }

  _saveQueue = _saveQueue.then(performExportAndWrite, performExportAndWrite);
  return _saveQueue;
}

// ========================================================
// INTERNAL: File indexing
// ========================================================

async function indexWorkspace() {
  if (_indexing || !_workspace) return;
  _indexing = true;

  if (_registryDb) {
    _registryDb.run('UPDATE registry SET index_status = ? WHERE workspace_path = ?', ['indexing', _workspace]);
    saveRegistry();
  }

  console.log('[PK] Starting incremental indexing...');
  var startTime = Date.now();
  var indexedCount = 0;
  var unchangedCount = 0;

  try {
    var result = await walkAndIndex(_workspace, _workspace);
    indexedCount = result.indexed;
    unchangedCount = result.unchanged;

    if (_registryDb) {
      var now = Date.now();
      var finalStatus = result.errors > 0 ? 'partial' : 'ready';
      _registryDb.run('UPDATE registry SET last_indexed = ?, index_status = ?, last_opened = ? WHERE workspace_path = ?', [now, finalStatus, now, _workspace]);
      saveRegistry();
    }

    saveProjectDb();
    var elapsed = Date.now() - startTime;
    console.log('[PK] Done —', indexedCount, 'indexed,', unchangedCount, 'unchanged in', elapsed, 'ms');
  } catch (e) {
    console.error('[PK] Indexing error:', e.message);
    if (_registryDb) {
      _registryDb.run('UPDATE registry SET index_status = ? WHERE workspace_path = ?', ['error', _workspace]);
      saveRegistry();
    }
  }

  _indexing = false;
  _indexReady = true;

  var pendingKeys = Object.keys(_pendingWatcherFiles);
  if (pendingKeys.length > 0) {
    _pendingWatcherFiles = {};
    for (var pki = 0; pki < pendingKeys.length; pki++) {
      scheduleIndexAndSave(pendingKeys[pki]);
    }
  }
}

async function walkAndIndex(rootDir, dirPath) {
  var indexed = 0;
  var unchanged = 0;
  var errors = 0;

  try {
    var entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];

      if (entry.name.startsWith('.') || entry.name === 'node_modules' ||
          entry.name === 'venv' || entry.name === '__pycache__') {
        continue;
      }

      var fullPath = path.join(dirPath, entry.name);

      if (entry.isSymbolicLink()) {
        try {
          var real = await fs.realpath(fullPath);
          var normReal = path.resolve(real).toLowerCase();
          var normRoot = path.resolve(rootDir).toLowerCase();
          if (normReal !== normRoot && !normReal.startsWith(normRoot + path.sep)) {
            continue;
          }
        } catch (_) {
          continue;
        }
      }

      if (entry.isDirectory()) {
        var sub = await walkAndIndex(rootDir, fullPath);
        indexed += sub.indexed;
        unchanged += sub.unchanged;
        errors += sub.errors;
        continue;
      }

      if (isBinaryExtension(entry.name)) continue;

      var relPath = path.relative(rootDir, fullPath);
      try {
        if (await indexSingleFile(relPath)) {
          indexed++;
        } else {
          unchanged++;
        }
      } catch (_) {
        errors++;
      }
    }
  } catch (_) {
    errors++;
  }

  return { indexed: indexed, unchanged: unchanged, errors: errors };
}

/**
 * Index a single file. Returns true if indexed, false if unchanged.
 * Compares stored full-file SHA-256 hash to accurately detect modifications across the entire file.
 */
async function indexSingleFile(relPath) {
  if (!_workspace || !_projectDb) return false;
  var fullPath = path.join(_workspace, relPath);

  try {
    var stat = await fs.stat(fullPath);
    if (!stat.isFile()) return false;

    var size = stat.size;
    var modified = stat.mtime.toISOString();

    var fd = null;
    var content = '';
    try {
      fd = await fs.open(fullPath, 'r');
      var maxIndexBytes = Math.min(size, 1048576); // Index up to 1MB of text chunks
      var buffer = Buffer.alloc(maxIndexBytes);
      var readRes = await fd.read(buffer, 0, maxIndexBytes, 0);
      var bytesRead = typeof readRes === 'object' && readRes.bytesRead != null ? readRes.bytesRead : readRes;
      content = buffer.subarray(0, bytesRead).toString('utf-8');
    } finally {
      if (fd) {
        try {
          await fd.close();
        } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      }
    }

    var hash = crypto.createHash('sha256').update(content).digest('hex');

    // Full-file hash + mtime comparison — skip if completely unchanged
    var existing = getFile(relPath);
    if (existing && existing.hash === hash && existing.last_modified === modified) {
      return false;
    }

    var ext = path.extname(relPath).toLowerCase();
    var language = langFromExt(ext);

    function runIndexTransaction() {
      if (!_projectDb || !_ready) return false;
      _projectDb.exec('BEGIN TRANSACTION;');
      try {
        var upsertFile = _projectDb.prepare(`
          INSERT INTO files (path, language, size, hash, last_modified, last_indexed)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(path) DO UPDATE SET
            language = excluded.language,
            size = excluded.size,
            hash = excluded.hash,
            last_modified = excluded.last_modified,
            last_indexed = excluded.last_indexed
        `);
        upsertFile.bind([relPath, language, size, hash, modified, Date.now()]);
        upsertFile.step();
        upsertFile.free();

        var idStmt = _projectDb.prepare('SELECT id FROM files WHERE path = ?');
        idStmt.bind([relPath]);
        var fileId = 0;
        if (idStmt.step()) fileId = Number(idStmt.getAsObject().id);
        idStmt.free();

        // Delete old chunks, create new ones
        _projectDb.run('DELETE FROM chunks WHERE file_id = ?', [fileId]);

        if (content.length > 0) {
          var insertChunk = _projectDb.prepare('INSERT INTO chunks (file_id, chunk_index, content) VALUES (?, ?, ?)');
          for (var ci = 0; ci < content.length; ci += 1000) {
            var chunkText = content.substring(ci, ci + 1000);
            insertChunk.bind([fileId, Math.floor(ci / 1000), chunkText]);
            insertChunk.step();
            insertChunk.reset();
          }
          insertChunk.free();
        }

        // Delete old symbols, parse and insert new ones
        _projectDb.run('DELETE FROM symbols WHERE file_id = ?', [fileId]);
        try {
          var symbols = parseSymbols(content, relPath);
          if (symbols && symbols.length) {
            var insertSymbol = _projectDb.prepare('INSERT INTO symbols (file_id, name, type, line) VALUES (?, ?, ?, ?)');
            for (var si = 0; si < symbols.length; si++) {
              var sym = symbols[si];
              insertSymbol.bind([fileId, sym.name || '', sym.type || '', sym.line || 1]);
              insertSymbol.step();
              insertSymbol.reset();
            }
            insertSymbol.free();
          }
        } catch (symErr) {
          console.debug('[PK] parseSymbols fallback:', symErr ? symErr.message : symErr);
        }

        _projectDb.exec('COMMIT;');
        return true;
      } catch (txErr) {
        try { _projectDb.exec('ROLLBACK;'); } catch (catchErr) { console.debug('[KNOWLEDGE] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
        return false;
      }
    }

    var txPromise = _indexWriteQueue.then(runIndexTransaction, runIndexTransaction);
    _indexWriteQueue = txPromise.then(function onTxDone() { return true; }, function onTxErr() { return false; });
    return await txPromise;
  } catch (_) {
    return false;
  }
}

// ========================================================
// INTERNAL: File watcher
// ========================================================

var _indexingTimers = {};
var _indexingQueue = {};

async function runIndexAndSave(relPath) {
  try {
    await indexSingleFile(relPath);
    await saveProjectDb();
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
}

function scheduleIndexAndSave(relPath) {
  if (_indexing) {
    _pendingWatcherFiles[relPath] = true;
    return;
  }

  if (_indexingTimers[relPath]) {
    clearTimeout(_indexingTimers[relPath]);
  }

  function onDebounceIndex() {
    delete _indexingTimers[relPath];
    var prev = _indexingQueue[relPath] || Promise.resolve();
    function runNextIndex() {
      return runIndexAndSave(relPath);
    }
    function cleanupQueue() {
      if (_indexingQueue[relPath] === current) {
        delete _indexingQueue[relPath];
      }
    }
    var current = prev.then(runNextIndex, runNextIndex);
    _indexingQueue[relPath] = current;
    current.then(cleanupQueue, cleanupQueue);
  }

  _indexingTimers[relPath] = setTimeout(onDebounceIndex, 80);
}

function handleWatcherFileChange(uri) {
  if (!_projectDb || !_ready) return;
  var relPath = path.relative(_workspace, uri.fsPath);
  if (!relPath || relPath.startsWith('..') || isBinaryExtension(relPath)) return;
  scheduleIndexAndSave(relPath);
}

function handleWatcherFileCreate(uri) {
  if (!_projectDb || !_ready) return;
  var relPath = path.relative(_workspace, uri.fsPath);
  if (!relPath || relPath.startsWith('..') || isBinaryExtension(relPath)) return;
  scheduleIndexAndSave(relPath);
}

function handleWatcherFileDelete(uri) {
  if (!_projectDb || !_ready) return;
  var relPath = path.relative(_workspace, uri.fsPath);
  if (!relPath || relPath.startsWith('..')) return;
  try {
    var escapedPath = relPath.replace(/'/g, "''");
    var fileCheck = _projectDb.exec("SELECT id FROM files WHERE path = '" + escapedPath + "'");
    if (fileCheck && fileCheck.length && fileCheck[0].values && fileCheck[0].values.length) {
      var fileId = Number(fileCheck[0].values[0][0]);
      _projectDb.run('DELETE FROM symbols WHERE file_id = ?', [fileId]);
      _projectDb.run('DELETE FROM chunks WHERE file_id = ?', [fileId]);
    }
    _projectDb.run('DELETE FROM files WHERE path = ?', [relPath]);
    saveProjectDb();
  } catch (_) {
    // Intentionally ignored to allow safe execution fallback
  }
}

function setupWatcher() {
  if (!_workspace) return;

  try {
    _fileWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(_workspace, '**/*')
    );

    _disposables.push(
      _fileWatcher.onDidChange(handleWatcherFileChange)
    );

    _disposables.push(
      _fileWatcher.onDidCreate(handleWatcherFileCreate)
    );

    _disposables.push(
      _fileWatcher.onDidDelete(handleWatcherFileDelete)
    );

    console.log('[PK] File watcher established');
  } catch (e) {
    console.error('[PK] Failed to set up file watcher:', e.message);
  }
}

// ========================================================
// INTERNAL: Helpers
// ========================================================

var BINARY_EXTS = {
  '.png': 1, '.jpg': 1, '.jpeg': 1, '.gif': 1, '.ico': 1, '.svg': 1,
  '.webp': 1, '.bmp': 1, '.mp3': 1, '.mp4': 1, '.wav': 1, '.ogg': 1,
  '.zip': 1, '.tar': 1, '.gz': 1, '.rar': 1, '.7z': 1, '.pdf': 1,
  '.doc': 1, '.docx': 1, '.xls': 1, '.xlsx': 1, '.ppt': 1, '.pptx': 1,
  '.exe': 1, '.dll': 1, '.so': 1, '.dylib': 1, '.wasm': 1, '.o': 1,
  '.a': 1, '.lib': 1, '.class': 1, '.pyc': 1, '.pyd': 1, '.ttf': 1,
  '.otf': 1, '.woff': 1, '.woff2': 1, '.eot': 1, '.map': 1
};

function isBinaryExtension(filename) {
  if (filename.endsWith('.min.js') || filename.endsWith('.min.css')) return true;
  return !!BINARY_EXTS[path.extname(filename).toLowerCase()];
}

function langFromExt(ext) {
  var map = {
    '.js': 'javascript', '.ts': 'typescript', '.jsx': 'javascript',
    '.tsx': 'typescript', '.py': 'python', '.rb': 'ruby',
    '.java': 'java', '.go': 'go', '.rs': 'rust', '.c': 'c',
    '.cpp': 'cpp', '.h': 'c-header', '.hpp': 'cpp-header',
    '.cs': 'csharp', '.swift': 'swift', '.kt': 'kotlin',
    '.scala': 'scala', '.php': 'php', '.html': 'html',
    '.css': 'css', '.scss': 'scss', '.less': 'less',
    '.json': 'json', '.xml': 'xml', '.yaml': 'yaml', '.yml': 'yaml',
    '.md': 'markdown', '.sql': 'sql', '.sh': 'bash', '.bash': 'bash',
    '.zsh': 'bash', '.ps1': 'powershell', '.dockerfile': 'dockerfile',
    '.tf': 'terraform', '.ini': 'ini', '.cfg': 'ini', '.conf': 'ini',
    '.env': 'dotenv', '.gitignore': 'ignore', '.eslintrc': 'json'
  };
  return map[ext] || 'text';
}

export function queryProjectDb(sqlQuery, params) {
  if (!_projectDb || !_ready) return [];
  var trimmed = String(sqlQuery || '').trim();
  if (!trimmed.toLowerCase().startsWith('select')) {
    throw new Error('Only read-only SELECT queries are allowed on the project database.');
  }
  try {
    _projectDb.run('PRAGMA query_only = ON');
    var stmt = _projectDb.prepare(trimmed);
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
  } catch (e) {
    throw new Error('SQL execution failed: ' + e.message);
  } finally {
    try {
      _projectDb.run('PRAGMA query_only = OFF');
    } catch (pragmaErr) {
      console.debug('[PK] Failed to restore PRAGMA query_only:', pragmaErr ? pragmaErr.message : pragmaErr);
    }
  }
}
