// knowledgeDbState.js
// Manages SQL.js registry.db and project index.db lifecycle, initialization state, and debounced saves.
// Pure functions, traditional function declarations only.

import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as sd from '../../repository/knowledge/sqliteDbRepo.js';

// ==========================================
// KNOWLEDGE BASE SQLITE STATE & PERSISTENCE
// ==========================================

var REGISTRY_VERSION = 1;
var INDEX_DB_VERSION = 2;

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
  kbState.projectDb.run('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)', ['db_version', String(INDEX_DB_VERSION)]);
  saveProjectDbNow();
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
