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

// ========================================================
// SEARCH FILES — glob-based filename search
// ========================================================

/**
 * Search for files matching a glob pattern.
 * Uses SQLite index when ready, falls back to filesystem walk.
 */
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
// SEARCH CONTENT — full-text content search
// ========================================================

/**
 * Search file contents for a query string.
 * Uses SQLite chunks table when ready, falls back to filesystem grep.
 */
export async function searchContent(query, rootDir, opts) {
  var safeRoot = typeof rootDir === 'string' ? rootDir : (rootDir && (rootDir.fsPath || rootDir.workspace || rootDir.path || '')) || '';
  if (!query || !safeRoot) return [];
  opts = opts || {};

  // Scoped folder searches and ~/.coderun/sandbox bypass the workspace SQLite index and grep the target tree directly
  if (opts.bypassIndex || opts.isSandbox) {
    return await fallbackGrep(query, safeRoot);
  }

  var indexedMatches = [];
  var status = projectKnowledge.getIndexStatus();
  if (status.ready && status.indexed) {
    try {
      var results = projectKnowledge.searchChunks(query);
      if (results && results.length) {
        for (var ci = 0; ci < results.length; ci++) {
          var checkFullChunk = path.resolve(safeRoot, results[ci].path);
          if (existsSync(checkFullChunk)) {
            indexedMatches.push(results[ci]);
          }
        }
      }
    } catch (chunkErr) {
      console.debug('[SEARCH] Indexed chunk fallback to fs grep:', chunkErr ? chunkErr.message : chunkErr);
    }
  }

  // Merge fresh/unindexed filesystem grep results with SQLite hits so newly written files are never shadowed
  var fsMatches = await fallbackGrep(query, safeRoot);
  if (indexedMatches.length === 0) {
    return fsMatches;
  }

  var seenPaths = {};
  var merged = [];
  for (var ii = 0; ii < indexedMatches.length; ii++) {
    var iPathKey = normalizePathSlashes(indexedMatches[ii].path).toLowerCase();
    if (!seenPaths[iPathKey]) {
      seenPaths[iPathKey] = true;
      merged.push(indexedMatches[ii]);
    }
  }
  for (var fi = 0; fi < fsMatches.length; fi++) {
    var fPathKey = normalizePathSlashes(fsMatches[fi].path).toLowerCase();
    if (!seenPaths[fPathKey]) {
      seenPaths[fPathKey] = true;
      merged.push(fsMatches[fi]);
    }
  }
  return merged.slice(0, 20);
}

// ========================================================
// STATS
// ========================================================

/**
 * Get search engine status for display/prompt injection.
 */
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
        if (item.name === 'node_modules' || item.name === '.git' || item.name === '.venv' || item.name === '__pycache__') continue;
        if (item.name.startsWith('.')) continue;
        await walkFilesFallback(fullPath, regex, searchDir, matches, matchFullPath);
      } else {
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

async function runTouchFile(relPath) {
  try {
    await projectKnowledge.touchFile(relPath);
  } catch (touchErr) {
    console.debug('[SEARCH] Touch file skipped:', touchErr ? touchErr.message : touchErr);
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
      runTouchFile(normRel);
    }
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

async function walkGrepFallback(dir, lowerQuery, rootDir, results) {
  try {
    var entries = await fs.readdir(dir, { withFileTypes: true });
    for (var i = 0; i < entries.length; i++) {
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
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.venv' || entry.name.startsWith('.')) continue;
        await walkGrepFallback(fullPath, lowerQuery, rootDir, results);
      } else {
        var ext = path.extname(entry.name).toLowerCase();
        if (GREP_BINARY_EXTS[ext]) continue;
        try {
          var content = await fs.readFile(fullPath, 'utf-8');
          var lowerContent = content.toLowerCase();
          var idx = lowerContent.indexOf(lowerQuery);
          if (idx !== -1) {
            var start = Math.max(0, idx - 40);
            var end = Math.min(content.length, idx + lowerQuery.length + 40);
            var snippet = content.substring(start, end).replace(/\n/g, ' ');
            var relPath = path.relative(rootDir, fullPath);
            var matchesPattern = lowerQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            var matchesCount = (lowerContent.match(new RegExp(matchesPattern, 'g')) || []).length;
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

async function fallbackGrep(query, rootDir) {
  var results = [];
  var lowerQuery = query.toLowerCase();

  await walkGrepFallback(rootDir, lowerQuery, rootDir, results);
  results.sort(sortSearchResultsByMatches);
  return results.slice(0, 20);
}
