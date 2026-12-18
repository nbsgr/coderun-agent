import * as os from 'node:os';
import { readWorkspacePreview } from '../../repository/media/readWorkspacePreview.js';
// mediaPathSecurity.js
// Resolves allowed media storage roots and verifies containment for media file requests.
// Pure functions, traditional function declarations only.

import * as path from 'node:path';
import * as fs from 'node:fs';
import * as mm from '../../media/mediaManager.js';
import * as ps from '../../tools/pathSecurity.js';

// ==========================================
// MEDIA ROOT DISCOVERY & CONTAINMENT
// ==========================================

export function getAllowedMediaRoots(extensionContext) {
  var roots = [path.join(os.tmpdir(), 'coderun-agent', 'media')];
  var base = mm.getDefaultMediaStoragePath();
  var managed = base && (path.basename(base) === 'media' ? base : path.join(base, 'media'));
  var mediaFolder = extensionContext?.globalStorageUri
    ? path.join(extensionContext.globalStorageUri.fsPath, 'media') : managed;
  if (mediaFolder) roots.push(mediaFolder);
  if (managed && managed !== mediaFolder) roots.push(managed);
  var canonicalRoots = [];
  for (var ri = 0; ri < roots.length; ri++) {
    try {
      if (roots[ri] && fs.existsSync(roots[ri])) {
        var realRoot = fs.realpathSync.native(roots[ri]);
        if (!path.relative(roots[ri], realRoot)) canonicalRoots.push(realRoot);
      }
    } catch (realErr) {
      console.debug('[MEDIA] Media root realpath skipped:', realErr ? realErr.message : realErr);
    }
  }
  return { mediaFolder: mediaFolder, canonicalRoots: canonicalRoots };
}

function isCanonicalPathUnderRoot(targetReal, rootReal) {
  var normTarget = ps.normalizeSeparators(targetReal);
  var normRoot = ps.normalizeSeparators(rootReal);
  if (process.platform === 'win32') {
    normTarget = normTarget.toLowerCase();
    normRoot = normRoot.toLowerCase();
  }
  var prefix = normRoot.endsWith('/') ? normRoot : normRoot + '/';
  return normTarget === normRoot || normTarget.startsWith(prefix);
}

export function resolveContainedMediaFile(rawPath, extensionContext, wsFolder) {
  var rootInfo = getAllowedMediaRoots(extensionContext);
  var candidates = [];

  if (rawPath && typeof rawPath === 'string') {
    candidates.push(rawPath);
    var decoded = '';
    try {
      decoded = decodeURIComponent(rawPath.split('?')[0].split('#')[0]);
    } catch (decErr) {
      console.debug('[MEDIA] Decode skipped for path:', decErr ? decErr.message : decErr);
      decoded = rawPath.split('?')[0].split('#')[0];
    }
    if (decoded && decoded !== rawPath) candidates.push(decoded);
    var winMatch = decoded.match(/([a-zA-Z]:[\\\/].+)$/);
    if (winMatch && winMatch[1]) candidates.push(winMatch[1]);
    var cleanName = path.basename(decoded);
    if (cleanName && cleanName !== '.' && cleanName !== '..') {
      for (var ri = 0; ri < rootInfo.canonicalRoots.length; ri++) {
        candidates.push(path.join(rootInfo.canonicalRoots[ri], cleanName));
      }
    }
  }

  for (var ci = 0; ci < candidates.length; ci++) {
    var cand = candidates[ci];
    if (!cand || !fs.existsSync(cand)) continue;
    try {
      var stat = fs.statSync(cand);
      if (!stat.isFile()) continue;
      var realCand = fs.realpathSync(cand);
      for (var rj = 0; rj < rootInfo.canonicalRoots.length; rj++) {
        if (isCanonicalPathUnderRoot(realCand, rootInfo.canonicalRoots[rj])) {
          return realCand;
        }
      }
      if (wsFolder && isCanonicalPathUnderRoot(realCand, wsFolder) && readWorkspacePreview(realCand)) {
        return realCand;
      }
    } catch (candErr) {
      console.debug('[MEDIA] Media candidate check skipped:', candErr ? candErr.message : candErr);
    }
  }
  return '';
}
