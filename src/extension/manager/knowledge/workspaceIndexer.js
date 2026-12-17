// workspaceIndexer.js
// Initializes projectKnowledge, indexes workspace files/chunks/symbols, and watches filesystem changes.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as crypto from 'node:crypto';
import initSqlJs from 'sql.js';
import { parseSymbols } from '../../context/knowledge/symbolParser.js';
import * as kd from './knowledgeDbState.js';
import * as kq from './knowledgeQueryService.js';

// ==========================================
// WORKSPACE INDEXING & FILE WATCHER
// ==========================================

var BINARY_EXTS = {
  '.png': 1, '.jpg': 1, '.jpeg': 1, '.gif': 1, '.ico': 1, '.svg': 1,
  '.webp': 1, '.bmp': 1, '.mp3': 1, '.mp4': 1, '.wav': 1, '.ogg': 1,
  '.zip': 1, '.tar': 1, '.gz': 1, '.rar': 1, '.7z': 1, '.pdf': 1,
  '.doc': 1, '.docx': 1, '.xls': 1, '.xlsx': 1, '.ppt': 1, '.pptx': 1,
  '.exe': 1, '.dll': 1, '.so': 1, '.dylib': 1, '.wasm': 1, '.o': 1,
  '.a': 1, '.lib': 1, '.class': 1, '.pyc': 1, '.pyd': 1, '.ttf': 1,
  '.otf': 1, '.woff': 1, '.woff2': 1, '.eot': 1, '.map': 1
};

var EXT_LANG_MAP = {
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

var IGNORED_INDEX_DIRS = {
  node_modules: 1,
  '.git': 1,
  venv: 1,
  '.venv': 1,
  __pycache__: 1,
  dist: 1,
  build: 1,
  out: 1,
  coverage: 1,
  scratch: 1
};

var IGNORED_INDEX_BASENAMES = {
  'package-lock.json': 1,
  'yarn.lock': 1,
  'pnpm-lock.yaml': 1,
  'composer.lock': 1,
  'cargo.lock': 1,
  'poetry.lock': 1
};

function isExcludedIndexPath(relPath) {
  var norm = String(relPath || '').replace(/\\/g, '/');
  if (!norm) return true;
  var segments = norm.split('/');
  for (var si = 0; si < segments.length - 1; si++) {
    var seg = segments[si];
    if (!seg || seg.startsWith('.') || IGNORED_INDEX_DIRS[seg]) {
      return true;
    }
  }
  var base = segments[segments.length - 1].toLowerCase();
  if (IGNORED_INDEX_BASENAMES[base] || base.endsWith('.vsix') || base.endsWith('.min.js') || base.endsWith('.min.css')) {
    return true;
  }
  return Boolean(BINARY_EXTS[path.extname(base)]);
}

function langFromExt(ext) {
  return EXT_LANG_MAP[ext] || 'text';
}

async function indexSingleFile(relPath) {
  var st = kd.getKnowledgeState();
  if (!st.workspace || !st.projectDb || isExcludedIndexPath(relPath)) return false;
  var fullPath = path.join(st.workspace, relPath);
  try {
    var stat = await fs.stat(fullPath);
    if (!stat.isFile()) return false;
    var size = stat.size;
    var modified = stat.mtime.toISOString();

    var fd = null;
    var content = '';
    try {
      fd = await fs.open(fullPath, 'r');
      var maxSymbolBytes = Math.min(size, 524288);
      var buffer = Buffer.alloc(maxSymbolBytes);
      var readRes = await fd.read(buffer, 0, maxSymbolBytes, 0);
      var bytesRead = typeof readRes === 'object' && readRes.bytesRead != null ? readRes.bytesRead : readRes;
      content = buffer.subarray(0, bytesRead).toString('utf-8');
    } finally {
      if (fd) {
        try {
          await fd.close();
        } catch (closeErr) {
          console.debug('[KNOWLEDGE] fd.close fallback:', closeErr ? closeErr.message : closeErr);
        }
      }
    }

    var hash = crypto.createHash('sha256').update(content).digest('hex');
    var existing = kq.getFile(relPath);
    if (existing && existing.hash === hash && existing.last_modified === modified) return false;

    var language = langFromExt(path.extname(relPath).toLowerCase());
    function runIndexTransaction() {
      if (!st.projectDb || !st.ready) return false;
      st.projectDb.exec('BEGIN TRANSACTION;');
      try {
        var upsertFile = st.projectDb.prepare(`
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

        var idStmt = st.projectDb.prepare('SELECT id FROM files WHERE path = ?');
        idStmt.bind([relPath]);
        var fileId = 0;
        if (idStmt.step()) fileId = Number(idStmt.getAsObject().id);
        idStmt.free();

        // Keep chunks table empty (metadata + symbols only) to minimize WASM RAM usage
        st.projectDb.run('DELETE FROM chunks WHERE file_id = ?', [fileId]);

        st.projectDb.run('DELETE FROM symbols WHERE file_id = ?', [fileId]);
        try {
          var symbols = parseSymbols(content, relPath);
          if (symbols && symbols.length) {
            var insertSymbol = st.projectDb.prepare('INSERT INTO symbols (file_id, name, type, line) VALUES (?, ?, ?, ?)');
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
        st.projectDb.exec('COMMIT;');
        return true;
      } catch (txErr) {
        try {
          st.projectDb.exec('ROLLBACK;');
        } catch (rbErr) {
          console.debug('[KNOWLEDGE] Rollback skipped:', rbErr ? rbErr.message : rbErr);
        }
        return false;
      }
    }

    var txPromise = st.indexWriteQueue.then(runIndexTransaction, runIndexTransaction);
    st.indexWriteQueue = txPromise.then(function onTxDone() { return true; }, function onTxErr() { return false; });
    return await txPromise;
  } catch (idxErr) {
    // A delete notification may race the queued stat or open.
    if (idxErr?.code === 'ENOENT') return false;
    console.debug('[PK] indexSingleFile skipped:', idxErr ? idxErr.message : idxErr);
    return false;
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
      if (entry.name.startsWith('.') || IGNORED_INDEX_DIRS[entry.name]) continue;
      var fullPath = path.join(dirPath, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          var normReal = path.resolve(await fs.realpath(fullPath)).toLowerCase();
          var normRoot = path.resolve(rootDir).toLowerCase();
          if (normReal !== normRoot && !normReal.startsWith(normRoot + path.sep)) continue;
        } catch (symLinkErr) {
          console.debug('[PK] Symlink check skipped:', symLinkErr ? symLinkErr.message : symLinkErr);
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
      var relEntryPath = path.relative(rootDir, fullPath);
      if (isExcludedIndexPath(relEntryPath)) continue;
      try {
        if (await indexSingleFile(relEntryPath)) indexed++;
        else unchanged++;
      } catch (fileErr) {
        console.debug('[PK] Index file error:', fileErr ? fileErr.message : fileErr);
        errors++;
      }
    }
  } catch (dirErr) {
    console.debug('[PK] Directory read error:', dirErr ? dirErr.message : dirErr);
    errors++;
  }
  return { indexed: indexed, unchanged: unchanged, errors: errors };
}

async function runIndexAndSave(relPath) {
  try {
    await indexSingleFile(relPath);
    kd.saveProjectDb();
  } catch (saveErr) {
    console.debug('[PK] Background index save skipped:', saveErr ? saveErr.message : saveErr);
  }
}

function scheduleIndexAndSave(relPath) {
  var st = kd.getKnowledgeState();
  if (st.indexing) {
    st.pendingWatcherFiles[relPath] = true;
    return;
  }
  if (st.indexingTimers[relPath]) clearTimeout(st.indexingTimers[relPath]);
  function onDebounceIndex() {
    delete st.indexingTimers[relPath];
    var prev = st.indexingQueue[relPath] || Promise.resolve();
    function runNextIndex() { return runIndexAndSave(relPath); }
    function cleanupQueue() {
      if (st.indexingQueue[relPath] === current) delete st.indexingQueue[relPath];
    }
    var current = prev.then(runNextIndex, runNextIndex);
    st.indexingQueue[relPath] = current;
    current.then(cleanupQueue, cleanupQueue);
  }
  st.indexingTimers[relPath] = setTimeout(onDebounceIndex, 80);
}

async function indexWorkspace() {
  var st = kd.getKnowledgeState();
  if (st.indexing || !st.workspace) return;
  st.indexing = true;
  if (st.registryDb) {
    st.registryDb.run('UPDATE registry SET index_status = ? WHERE workspace_path = ?', ['indexing', st.workspace]);
    kd.saveRegistry();
  }
  try {
    var result = await walkAndIndex(st.workspace, st.workspace);
    if (st.registryDb) {
      var now = Date.now();
      st.registryDb.run('UPDATE registry SET last_indexed = ?, index_status = ?, last_opened = ? WHERE workspace_path = ?',
        [now, result.errors > 0 ? 'partial' : 'ready', now, st.workspace]);
      kd.saveRegistry();
    }
    kd.saveProjectDb();
    var heapMb = (process.memoryUsage().heapUsed / 1048576).toFixed(2);
    console.log('[PK] Indexing complete — indexed: ' + result.indexed + ', unchanged: ' + result.unchanged + ', heapUsed: ' + heapMb + ' MB');
  } catch (e) {
    console.error('[PK] Indexing error:', e.message);
    if (st.registryDb) {
      st.registryDb.run('UPDATE registry SET index_status = ? WHERE workspace_path = ?', ['error', st.workspace]);
      kd.saveRegistry();
    }
  }
  st.indexing = false;
  st.indexReady = true;

  var pendingKeys = Object.keys(st.pendingWatcherFiles);
  if (pendingKeys.length > 0) {
    st.pendingWatcherFiles = {};
    for (var pki = 0; pki < pendingKeys.length; pki++) scheduleIndexAndSave(pendingKeys[pki]);
  }
}

function setupWatcher() {
  var st = kd.getKnowledgeState();
  if (!st.workspace) return;
  function handleWatcherUpsert(uri) {
    if (!st.projectDb || !st.ready) return;
    var relPath = path.relative(st.workspace, uri.fsPath);
    if (!relPath || relPath.startsWith('..') || isExcludedIndexPath(relPath)) return;
    scheduleIndexAndSave(relPath);
  }
  function handleWatcherDelete(uri) {
    if (!st.projectDb || !st.ready) return;
    var relPath = path.relative(st.workspace, uri.fsPath);
    if (!relPath || relPath.startsWith('..')) return;
    try {
      var escapedPath = relPath.replace(/'/g, "''");
      var fileCheck = st.projectDb.exec("SELECT id FROM files WHERE path = '" + escapedPath + "'");
      if (fileCheck && fileCheck.length && fileCheck[0].values && fileCheck[0].values.length) {
        var fileId = Number(fileCheck[0].values[0][0]);
        st.projectDb.run('DELETE FROM symbols WHERE file_id = ?', [fileId]);
        st.projectDb.run('DELETE FROM chunks WHERE file_id = ?', [fileId]);
      }
      st.projectDb.run('DELETE FROM files WHERE path = ?', [relPath]);
      kd.saveProjectDb();
    } catch (delErr) {
      console.debug('[PK] Watcher delete fallback:', delErr ? delErr.message : delErr);
    }
  }
  try {
    st.fileWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(st.workspace, '**/*'));
    st.disposables.push(st.fileWatcher.onDidChange(handleWatcherUpsert));
    st.disposables.push(st.fileWatcher.onDidCreate(handleWatcherUpsert));
    st.disposables.push(st.fileWatcher.onDidDelete(handleWatcherDelete));
  } catch (e) {
    console.error('[PK] Failed to set up file watcher:', e.message);
  }
}

export async function initialize(context) {
  var st = kd.getKnowledgeState();
  if (st.ready) return;
  var folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) return;
  st.workspace = folders[0].uri.fsPath;
  st.projectName = path.basename(st.workspace);
  st.globalStorage = context.globalStorageUri.fsPath;
  try {
    await fs.mkdir(st.globalStorage, { recursive: true });
  } catch (mkErr) {
    console.debug('[PK] globalStorage mkdir skipped:', mkErr ? mkErr.message : mkErr);
  }
  st.workspaceHash = crypto.createHash('sha256').update(st.workspace).digest('hex').substring(0, 8).toUpperCase();
  st.projectFolder = st.projectName + '_' + st.workspaceHash;
  var legacyProjectDir = path.join(st.globalStorage, 'projects', st.projectFolder);
  var workspaceStoragePath = context && context.storageUri && context.storageUri.fsPath ? context.storageUri.fsPath : '';
  st.projectDir = workspaceStoragePath ? workspaceStoragePath : legacyProjectDir;
  st.projectDbPath = path.join(st.projectDir, 'index.db');
  st.SQL = await initSqlJs();
  st.registryPath = path.join(st.globalStorage, 'registry.db');
  await kd.openRegistry();
  await kd.registerWorkspace();
  await kd.openProjectDb();
  if (workspaceStoragePath && st.projectDir !== legacyProjectDir) {
    await kd.migrateAndRemoveLegacyProjectDir(legacyProjectDir);
  }
  setupWatcher();
  indexWorkspace();
  st.ready = true;
  console.log('[PK] Ready — project:', st.projectFolder, 'at', st.projectDbPath);
}

export async function touchFile(relPath) {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return;
  await indexSingleFile(relPath);
  kd.saveProjectDb();
}

export async function reindexWorkspace() {
  var st = kd.getKnowledgeState();
  if (!st.projectDb || !st.ready) return;
  try {
    st.projectDb.run('DELETE FROM symbols');
    st.projectDb.run('DELETE FROM chunks');
    st.projectDb.run('DELETE FROM files');
    kd.saveProjectDb();
  } catch (clrErr) {
    console.debug('[PK] Reindex table clear fallback:', clrErr ? clrErr.message : clrErr);
  }
  await indexWorkspace();
}

export async function dispose() {
  await kd.closeKnowledgeStores();
}
