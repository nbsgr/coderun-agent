// ========================================================
// searchManager.js — Search abstraction layer for the project index.
// All search tools delegate here instead of accessing SQLite or filesystem directly.
// Future: semantic_search, symbol_search, dependency_search all route through this.
//
// Call chain:  tool → searchManager.searchFiles() / searchContent()
//                → projectKnowledge (SQLite) if index is ready
//                → filesystem fallback if index is unavailable
//                → schedules background re-index for files found via fallback
// ========================================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import * as projectKnowledge from './projectKnowledge.js';

function normalizePathSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

var MAX_GREP_FILE_BYTES = 524288; // 512 KB cap per file during content grep
var MAX_GREP_FILES_SCANNED = 5000;
var MAX_GREP_RAW_MATCHES = 100;
var MAX_GREP_DURATION_MS = 2500;
var MAX_TOUCH_BATCH_PER_WALK = 25;

var SEARCH_IGNORED_DIRS = {
  node_modules: 1,
  '.git': 1,
  '.venv': 1,
  venv: 1,
  __pycache__: 1,
  dist: 1,
  build: 1,
  out: 1,
  coverage: 1,
  scratch: 1
};

var SEARCH_IGNORED_FILES = {
  'package-lock.json': 1,
  'yarn.lock': 1,
  'pnpm-lock.yaml': 1,
  'composer.lock': 1,
  'cargo.lock': 1,
  'poetry.lock': 1
};

function isIgnoredSearchFile(filename) {
  var lower = String(filename || '').toLowerCase();
  return Boolean(SEARCH_IGNORED_FILES[lower] || lower.endsWith('.vsix') || lower.endsWith('.min.js') || lower.endsWith('.min.css'));
}

// ========================================================
// SEARCH FILES — glob-based filename search
// ========================================================

// Search for files matching a glob pattern using SQLite index when ready or bounded fs walk fallback
export async function searchFiles(pattern, rootDir, subDir) {
  var safeRoot = typeof rootDir === 'string' ? rootDir : (rootDir && (rootDir.fsPath || rootDir.workspace || rootDir.path || '')) || '';
  if (!pattern || !safeRoot) return [];

  var cleanSubDir = normalizePathSlashes(subDir || '').replace(/^\/+|\/+$/g, '');
  var regex = globToRegex(pattern);
  var matchFullPath = normalizePathSlashes(pattern).indexOf('/') !== -1;

  var status = projectKnowledge.getIndexStatus();
  if (status.ready && status.indexed) {
    try {
      var likePattern = pattern.replace(/\*\*/g, '*').replace(/\?/g, '_');
      var sqlLike = patternToLike(likePattern);
      var results = projectKnowledge.searchByGlob(sqlLike, cleanSubDir);
      if (results && results.length) {
        var existing = [];
        var seen = {};
        for (var ri = 0; ri < results.length; ri++) {
          var norm = normalizePathSlashes(results[ri]);
          var relTarget = (cleanSubDir && norm.indexOf(cleanSubDir + '/') === 0) ? norm.slice(cleanSubDir.length + 1) : norm;
          var testTarget = matchFullPath ? relTarget : path.posix.basename(norm);
          if (!regex.test(testTarget)) continue;
          var checkFull = path.resolve(safeRoot, results[ri]);
          if (!seen[norm] && existsSync(checkFull)) {
            seen[norm] = true;
            existing.push(norm);
          }
        }
        if (existing.length > 0) {
          return existing;
        }
      }
    } catch (idxSearchErr) {
      console.debug('[SEARCH] Indexed glob fallback to fs walk:', idxSearchErr ? idxSearchErr.message : idxSearchErr);
    }
  }

  var rawMatches = await fallbackWalk(pattern, safeRoot, cleanSubDir);
  var outMatches = [];
  var seenMap = {};
  for (var mi = 0; mi < rawMatches.length; mi++) {
    var nMatch = normalizePathSlashes(rawMatches[mi]);
    if (!seenMap[nMatch]) {
      seenMap[nMatch] = true;
      outMatches.push(nMatch);
    }
  }
  return outMatches;
}

// ========================================================
// SEARCH CONTENT — bounded full-text content search
// ========================================================

// Search file contents for a query string via bounded filesystem grep (index.db stores metadata/symbols only)
export async function searchContent(query, rootDir, opts) {
  var safeRoot = typeof rootDir === 'string' ? rootDir : (rootDir && (rootDir.fsPath || rootDir.workspace || rootDir.path || '')) || '';
  if (!query || !safeRoot) return [];
  opts = opts || {};

  return await fallbackGrep(query, safeRoot, opts.allowFile);
}

// ========================================================
// STATS
// ========================================================

// Get search engine status for display/prompt injection
export function getSearchStatus() {
  var status = projectKnowledge.getIndexStatus();
  var stats = projectKnowledge.getStats();
  return {
    ready: status.ready,
    indexed: status.indexed,
    totalFiles: status.ready ? (stats.tables && stats.tables.files ? Number(stats.tables.files) : 0) : 0,
    usingIndex: status.ready && status.indexed
  };
}

// ========================================================
// INTERNAL: Glob → SQL LIKE conversion
// ========================================================

function patternToLike(pattern) {
  var like = pattern;
  like = like.replace(/\*/g, '%');
  like = like.replace(/\?/g, '_');
  like = like.replace(/\./g, '.');
  like = like.replace(/^[.\\/]+/, '');
  if (!like.startsWith('%')) like = '%' + like;
  if (like.includes('.') && !like.endsWith('%')) like = like + '%';
  else if (!like.endsWith('%')) like = like + '%';
  return like;
}

// ========================================================
// INTERNAL: Filesystem fallback walk
// ========================================================

function globToRegex(pat) {
  var normPat = normalizePathSlashes(pat || '').replace(/^\.\//, '');
  var out = '';
  for (var i = 0; i < normPat.length; i++) {
    var ch = normPat.charAt(i);
    if (ch === '*') {
      if (normPat.charAt(i + 1) === '*') {
        if (normPat.charAt(i + 2) === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += normPat.indexOf('/') !== -1 ? '[^/]*' : '.*';
      }
    } else if (ch === '?') {
      out += normPat.indexOf('/') !== -1 ? '[^/]' : '.';
    } else if ('-[\\]{}()+.,^$|#'.indexOf(ch) !== -1) {
      out += '\\' + ch;
    } else if (/\s/.test(ch)) {
      out += '\\s';
    } else {
      out += ch;
    }
  }
  return new RegExp('^' + out + '$', 'i');
}

function isWithinBoundary(targetPath, rootDir) {
  var t = path.resolve(targetPath).toLowerCase();
  var r = path.resolve(rootDir).toLowerCase();
  return t === r || t.startsWith(r + path.sep);
}

async function walkFilesFallback(dir, regex, searchDir, matches, matchFullPath) {
  try {
    var list = await fs.readdir(dir, { withFileTypes: true });
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var fullPath = path.resolve(dir, item.name);

      if (item.isSymbolicLink()) {
        try {
          var real = await fs.realpath(fullPath);
          if (!isWithinBoundary(real, searchDir)) continue;
        } catch (symErr) {
          console.debug('[SEARCH] Invalid symlink skipped:', symErr ? symErr.message : symErr);
          continue;
        }
      }

      if (item.isDirectory()) {
        if (item.name.startsWith('.') || SEARCH_IGNORED_DIRS[item.name]) continue;
        await walkFilesFallback(fullPath, regex, searchDir, matches, matchFullPath);
      } else {
        if (isIgnoredSearchFile(item.name)) continue;
        var relPath = path.relative(searchDir, fullPath);
        var testTarget = matchFullPath ? normalizePathSlashes(relPath) : item.name;
        if (regex.test(testTarget)) {
          matches.push(relPath);
        }
      }
    }
  } catch (walkErr) {
    console.debug('[SEARCH] Directory walk skipped:', walkErr ? walkErr.message : walkErr);
  }
}

async function scheduleBatchTouchFiles(relPaths) {
  var limit = Math.min(relPaths.length, MAX_TOUCH_BATCH_PER_WALK);
  for (var ti = 0; ti < limit; ti++) {
    try {
      await projectKnowledge.touchFile(relPaths[ti]);
    } catch (touchErr) {
      console.debug('[SEARCH] Batch touch skipped:', touchErr ? touchErr.message : touchErr);
    }
  }
}

async function fallbackWalk(pattern, rootDir, subDir) {
  var safeRoot = typeof rootDir === 'string' ? rootDir : (rootDir && (rootDir.fsPath || rootDir.workspace || rootDir.path || '')) || '';
  var searchDir = subDir ? path.join(safeRoot, subDir) : safeRoot;
  var rawMatches = [];
  var regex = globToRegex(pattern);
  var matchFullPath = normalizePathSlashes(pattern).indexOf('/') !== -1;

  if (existsSync(searchDir)) {
    await walkFilesFallback(searchDir, regex, searchDir, rawMatches, matchFullPath);
  }

  var finalMatches = [];
  var seen = {};
  for (var m = 0; m < rawMatches.length; m++) {
    var rawRel = subDir ? path.join(subDir, rawMatches[m]) : rawMatches[m];
    var normRel = normalizePathSlashes(rawRel);
    if (!seen[normRel]) {
      seen[normRel] = true;
      finalMatches.push(normRel);
    }
  }

  if (finalMatches.length > 0) {
    scheduleBatchTouchFiles(finalMatches).catch(function onBatchTouchErr(batchErr) {
      console.debug('[SEARCH] Background touch batch skipped:', batchErr ? batchErr.message : batchErr);
    });
  }

  return finalMatches;
}

// ========================================================
// INTERNAL: Filesystem fallback grep
// ========================================================

var GREP_BINARY_EXTS = {
  '.png':1,'.jpg':1,'.jpeg':1,'.gif':1,'.ico':1,'.svg':1,'.webp':1,
  '.bmp':1,'.mp3':1,'.mp4':1,'.wav':1,'.ogg':1,'.zip':1,'.tar':1,'.gz':1,
  '.rar':1,'.7z':1,'.pdf':1,'.doc':1,'.docx':1,'.xls':1,'.xlsx':1,
  '.exe':1,'.dll':1,'.so':1,'.dylib':1,'.wasm':1,'.o':1,'.a':1,'.lib':1,
  '.class':1,'.pyc':1,'.pyd':1,'.ttf':1,'.otf':1,'.woff':1,'.woff2':1,'.eot':1
};

function sortSearchResultsByMatches(a, b) {
  return b.matches - a.matches;
}

function isGrepBudgetExhausted(scanState) {
  if (!scanState) return false;
  if (scanState.filesScanned >= MAX_GREP_FILES_SCANNED || scanState.matchesFound >= MAX_GREP_RAW_MATCHES || Date.now() >= scanState.deadlineMs) {
    scanState.truncated = true;
    return true;
  }
  return false;
}

async function walkGrepFallback(dir, lowerQuery, rootDir, results, scanState) {
  if (isGrepBudgetExhausted(scanState)) return;
  try {
    var entries = await fs.readdir(dir, { withFileTypes: true });
    for (var i = 0; i < entries.length; i++) {
      if (isGrepBudgetExhausted(scanState)) return;
      var entry = entries[i];
      var fullPath = path.resolve(dir, entry.name);

      if (entry.isSymbolicLink()) {
        try {
          var real = await fs.realpath(fullPath);
          if (!isWithinBoundary(real, rootDir)) continue;
        } catch (symErr) {
          console.debug('[SEARCH] Grep symlink skipped:', symErr ? symErr.message : symErr);
          continue;
        }
      }

      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SEARCH_IGNORED_DIRS[entry.name]) continue;
        await walkGrepFallback(fullPath, lowerQuery, rootDir, results, scanState);
      } else {
        if (isIgnoredSearchFile(entry.name)) continue;
        var ext = path.extname(entry.name).toLowerCase();
        if (GREP_BINARY_EXTS[ext]) continue;
        scanState.filesScanned += 1;
        try {
          if (scanState.allowFile && !scanState.allowFile(fullPath)) continue;
          var stat = await fs.stat(fullPath);
          if (!stat.isFile() || stat.size > MAX_GREP_FILE_BYTES) continue;
          var content = await fs.readFile(fullPath, 'utf-8');
          var lowerContent = content.toLowerCase();
          var idx = lowerContent.indexOf(lowerQuery);
          if (idx !== -1) {
            var start = Math.max(0, idx - 40);
            var end = Math.min(content.length, idx + lowerQuery.length + 40);
            var snippet = content.substring(start, end).replace(/\n/g, ' ');
            var relPath = path.relative(rootDir, fullPath);
            var matchesCount = 0;
            var scanPos = idx;
            var step = Math.max(1, lowerQuery.length);
            while (scanPos !== -1) {
              matchesCount += 1;
              scanPos = lowerContent.indexOf(lowerQuery, scanPos + step);
            }
            scanState.matchesFound += 1;
            results.push({
              path: relPath,
              matches: matchesCount,
              snippet: '...' + snippet + '...'
            });
          }
        } catch (readErr) {
          console.debug('[SEARCH] Grep file read skipped:', readErr ? readErr.message : readErr);
        }
      }
    }
  } catch (dirErr) {
    console.debug('[SEARCH] Grep directory skipped:', dirErr ? dirErr.message : dirErr);
  }
}

async function fallbackGrep(query, rootDir, allowFile) {
  var results = [];
  var lowerQuery = query.toLowerCase();
  var scanState = {
    allowFile,
    filesScanned: 0,
    matchesFound: 0,
    deadlineMs: Date.now() + MAX_GREP_DURATION_MS,
    truncated: false
  };

  await walkGrepFallback(rootDir, lowerQuery, rootDir, results, scanState);
  results.sort(sortSearchResultsByMatches);
  return results.slice(0, 20);
}
