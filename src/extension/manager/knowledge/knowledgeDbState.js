// knowledgeDbState.js
// Manages SQL.js registry.db and project index.db lifecycle, initialization state, and debounced saves.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as pa from 'node:path';
import * as sd from '../../repository/knowledge/sqliteDbRepo.js';

// ==========================================
// KNOWLEDGE BASE SQLITE STATE & PERSISTENCE
// ==========================================

var REGISTRY_VERSION = 1;
var INDEX_DB_VERSION = 3;

var kbState = {
  SQL: null,
  registryDb: null,
  registryPath: null,
  projectDb: null,
  projectDbPath: null,
  globalStorage: null,
  workspace: null,
  workspaceHash: null,
  projectName: null,
  projectFolder: null,
  projectDir: null,
  ready: false,
  dbReady: false,
  indexReady: false,
  indexing: false,
  pendingWatcherFiles: {},
  fileWatcher: null,
  disposables: [],
  saveTimer: null,
  indexWriteQueue: Promise.resolve(),
  indexingTimers: {},
  indexingQueue: {}
};

export function getKnowledgeState() {
  return kbState;
}

export function isDbReady() {
  return kbState.dbReady;
}

export function isIndexReady() {
  return kbState.indexReady;
}

export function saveRegistry() {
  if (!kbState.registryDb || !kbState.registryPath) return Promise.resolve();
  return sd.enqueueDbFileWrite(kbState.registryDb, kbState.registryPath);
}

export function saveProjectDbNow() {
  return sd.enqueueDbFileWrite(kbState.projectDb, kbState.projectDbPath);
}

function handleSaveTimeout() {
  kbState.saveTimer = null;
  saveProjectDbNow();
}

export function saveProjectDb() {
  if (kbState.saveTimer) clearTimeout(kbState.saveTimer);
  kbState.saveTimer = setTimeout(handleSaveTimeout, 2000);
}

export function save() {
  saveProjectDb();
}

export async function openRegistry() {
  try {
    if (existsSync(kbState.registryPath)) {
      var buf = await fs.readFile(kbState.registryPath);
      kbState.registryDb = new kbState.SQL.Database(buf);
    } else {
      kbState.registryDb = new kbState.SQL.Database();
    }
  } catch (e) {
    console.error('[PK] Registry error:', e.message);
    kbState.registryDb = new kbState.SQL.Database();
  }

  kbState.registryDb.run('PRAGMA journal_mode=WAL');
  kbState.registryDb.run('PRAGMA synchronous=NORMAL');
  kbState.registryDb.run('PRAGMA foreign_keys=ON');
  kbState.registryDb.run(`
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
  kbState.registryDb.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT \'\')');

  var verStmt = kbState.registryDb.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  verStmt.bind(['version', String(REGISTRY_VERSION)]);
  verStmt.step();
  verStmt.free();
  saveRegistry();
}

export async function registerWorkspace() {
  if (!kbState.registryDb || !kbState.workspace || !kbState.workspaceHash) return;
  var now = Date.now();
  var stmt = kbState.registryDb.prepare(`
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
  stmt.bind([kbState.workspace, kbState.projectName, kbState.workspaceHash, kbState.projectFolder, INDEX_DB_VERSION, now, now]);
  stmt.step();
  stmt.free();
  saveRegistry();
}

export async function openProjectDb() {
  try {
    await fs.mkdir(kbState.projectDir, { recursive: true });
  } catch (mkErr) {
    console.debug('[PK] Project dir mkdir skipped:', mkErr ? mkErr.message : mkErr);
  }

  try {
    if (existsSync(kbState.projectDbPath)) {
      var buf = await fs.readFile(kbState.projectDbPath);
      kbState.projectDb = new kbState.SQL.Database(buf);
    } else {
      kbState.projectDb = new kbState.SQL.Database();
    }
  } catch (e) {
    console.error('[PK] Project DB error:', e.message);
    kbState.projectDb = new kbState.SQL.Database();
  }

  kbState.projectDb.run('PRAGMA journal_mode=WAL');
  kbState.projectDb.run('PRAGMA synchronous=NORMAL');
  kbState.projectDb.run('PRAGMA foreign_keys=ON');
  kbState.projectDb.run(`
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
  kbState.projectDb.run(`
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL DEFAULT '',
      embedding BLOB DEFAULT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id)
    )
  `);
  kbState.projectDb.run('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT \'\')');
  kbState.projectDb.run(`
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
    var cols = kbState.projectDb.exec('PRAGMA table_info(checkpoints)');
    var colMap = {};
    if (cols.length && cols[0].values) {
      for (var ci = 0; ci < cols[0].values.length; ci++) {
        colMap[cols[0].values[ci][1]] = true;
      }
    }
    if (!colMap['existed']) kbState.projectDb.run('ALTER TABLE checkpoints ADD COLUMN existed INTEGER NOT NULL DEFAULT 1');
    if (!colMap['is_dir']) kbState.projectDb.run('ALTER TABLE checkpoints ADD COLUMN is_dir INTEGER NOT NULL DEFAULT 0');
    if (!colMap['extra_data']) kbState.projectDb.run("ALTER TABLE checkpoints ADD COLUMN extra_data TEXT NOT NULL DEFAULT ''");
    if (!colMap['agent_id']) kbState.projectDb.run('ALTER TABLE checkpoints ADD COLUMN agent_id TEXT DEFAULT NULL');
  } catch (mErr) {
    console.error('[PK] Checkpoints migration error:', mErr.message);
  }

  kbState.projectDb.run(`
    CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      line INTEGER NOT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id)
    )
  `);

  // Purge any legacy chunks table rows from v<=2 index.db and vacuum to reclaim WASM/disk space
  var shouldPurgeChunks = false;
  try {
    var verRows = kbState.projectDb.exec("SELECT value FROM metadata WHERE key = 'db_version'");
    var prevVer = (verRows.length && verRows[0].values && verRows[0].values.length) ? Number(verRows[0].values[0][0]) : 0;
    if (!Number.isFinite(prevVer) || prevVer < INDEX_DB_VERSION) {
      shouldPurgeChunks = true;
    } else {
      var chunkProbe = kbState.projectDb.exec('SELECT 1 FROM chunks LIMIT 1');
      if (chunkProbe.length && chunkProbe[0].values && chunkProbe[0].values.length) {
        shouldPurgeChunks = true;
      }
    }
  } catch (probeErr) {
    console.debug('[PK] Legacy chunk purge probe fallback:', probeErr ? probeErr.message : probeErr);
    shouldPurgeChunks = true;
  }

  if (shouldPurgeChunks) {
    try {
      kbState.projectDb.run('DELETE FROM chunks');
      kbState.projectDb.run('VACUUM');
      console.log('[PK] Purged legacy chunks and vacuumed index.db');
    } catch (purgeErr) {
      console.warn('[PK] Legacy chunk purge failed:', purgeErr ? purgeErr.message : purgeErr);
    }
  }

  kbState.projectDb.run('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)', ['db_version', String(INDEX_DB_VERSION)]);
  await saveProjectDbNow();
}

// Migrate undo checkpoints from legacy globalStorageUri/projects/<folder>/index.db and delete the old folder
export async function migrateAndRemoveLegacyProjectDir(legacyProjectDir) {
  if (!legacyProjectDir || !kbState.projectDb || !kbState.SQL || !existsSync(legacyProjectDir)) {
    return false;
  }
  var legacyDbPath = pa.join(legacyProjectDir, 'index.db');
  var migratedCount = 0;
  var legacyDb = null;

  if (existsSync(legacyDbPath)) {
    try {
      var buf = await fs.readFile(legacyDbPath);
      legacyDb = new kbState.SQL.Database(buf);
      var cpCheck = legacyDb.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='checkpoints'");
      if (cpCheck.length && cpCheck[0].values && cpCheck[0].values.length) {
        var stmt = legacyDb.prepare('SELECT id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id FROM checkpoints');
        var rows = [];
        try {
          while (stmt.step()) {
            rows.push(stmt.getAsObject());
          }
        } finally {
          stmt.free();
        }
        if (rows.length > 0) {
          kbState.projectDb.exec('BEGIN TRANSACTION;');
          try {
            var cpSql = 'INSERT OR IGNORE INTO checkpoints (id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
            for (var ri = 0; ri < rows.length; ri++) {
              var r = rows[ri];
              kbState.projectDb.run(cpSql, [
                r.id,
                r.file_path || '',
                r.content || '',
                Number(r.created_at) || 0,
                r.session_id || '',
                r.label || '',
                r.existed === undefined || r.existed === null ? 1 : Number(r.existed),
                Number(r.is_dir) || 0,
                r.extra_data || '',
                r.agent_id !== undefined ? r.agent_id : null
              ]);
              migratedCount += 1;
            }
            kbState.projectDb.exec('COMMIT;');
          } catch (txErr) {
            try {
              kbState.projectDb.exec('ROLLBACK;');
            } catch (rbErr) {
              console.debug('[PK] Legacy checkpoint rollback note:', rbErr ? rbErr.message : rbErr);
            }
            throw txErr;
          }
          await saveProjectDbNow();
        }
      }
    } catch (migErr) {
      console.warn('[PK] Legacy index.db checkpoint migration failed:', migErr ? migErr.message : migErr);
      return false;
    } finally {
      if (legacyDb) {
        try {
          legacyDb.close();
        } catch (closeErr) {
          console.debug('[PK] Legacy DB close note:', closeErr ? closeErr.message : closeErr);
        }
      }
    }
  }

  try {
    await fs.rm(legacyProjectDir, { recursive: true, force: true });
    console.log('[PK] Removed legacy project index folder (' + migratedCount + ' checkpoint(s) preserved):', legacyProjectDir);
    return true;
  } catch (rmErr) {
    console.warn('[PK] Failed to delete legacy project index folder:', rmErr ? rmErr.message : rmErr);
    return false;
  }
}

export async function closeKnowledgeStores() {
  if (kbState.saveTimer) {
    clearTimeout(kbState.saveTimer);
    kbState.saveTimer = null;
  }
  for (var tk in kbState.indexingTimers) {
    clearTimeout(kbState.indexingTimers[tk]);
  }
  kbState.indexingTimers = {};
  await kbState.indexWriteQueue;
  await saveProjectDbNow();
  await saveRegistry();
  for (var i = 0; i < kbState.disposables.length; i++) {
    kbState.disposables[i].dispose();
  }
  kbState.disposables = [];
  if (kbState.fileWatcher) {
    kbState.fileWatcher.dispose();
    kbState.fileWatcher = null;
  }
  if (kbState.projectDb) {
    kbState.projectDb.close();
    kbState.projectDb = null;
  }
  if (kbState.registryDb) {
    kbState.registryDb.close();
    kbState.registryDb = null;
  }
  kbState.ready = false;
  console.log('[PK] Disposed');
}
