// mediaManager.js — Manages persistent storage of generated images and videos
// Stores all generated media in VS Code globalStorage/media/ to prevent URL expiration,
// avoid localStorage quota limits, and maintain consistency across sessions and restarts.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import * as pathSecurity from '../tools/pathSecurity.js';
import * as urlSecurity from '../tools/urlSecurity.js';

var _defaultMediaStoragePath = null;
var MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024;

function makeMediaSuffix() {
  return Date.now() + '_' + crypto.randomBytes(4).toString('hex');
}

export function setDefaultMediaStoragePath(dirPath) {
  if (dirPath && typeof dirPath === 'string') {
    _defaultMediaStoragePath = dirPath;
  }
}

export function setStoragePath(dirPath) {
  setDefaultMediaStoragePath(dirPath);
}

export function getDefaultMediaStoragePath() {
  return _defaultMediaStoragePath;
}

export async function ensureMediaDir(baseStoragePath) {
  var targetBase = baseStoragePath || _defaultMediaStoragePath;
  if (!targetBase) return null;
  var mediaDir = path.basename(targetBase) === 'media' ? targetBase : path.join(targetBase, 'media');
  try {
    await fs.promises.mkdir(mediaDir, { recursive: true });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  return mediaDir;
}

export async function saveMediaFromDataOrUrl(baseStoragePath, sessionId, dataOrUrl, defaultExt) {
  if (!dataOrUrl) return null;
  if (typeof dataOrUrl === 'object' && dataOrUrl !== null) {
    if (dataOrUrl.data && Array.isArray(dataOrUrl.data) && dataOrUrl.data[0]) {
      dataOrUrl = dataOrUrl.data[0].url || dataOrUrl.data[0].b64_json || dataOrUrl.data[0];
    } else if (dataOrUrl.url) {
      dataOrUrl = dataOrUrl.url;
    }
  }
  if (!dataOrUrl) return null;
  var mediaDir = await ensureMediaDir(baseStoragePath);
  if (!mediaDir) return null;

  var safeSession = String(sessionId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  var uniqueTag = makeMediaSuffix();
  var ext = defaultExt || 'png';

  // Case 1: Data URL (e.g. data:image/png;base64,...)
  if (typeof dataOrUrl === 'string' && dataOrUrl.startsWith('data:')) {
    var match = dataOrUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      var mime = match[1];
      var base64Data = match[2];
      if (mime.indexOf('video') !== -1) {
        ext = 'mp4';
      } else if (mime.indexOf('jpeg') !== -1 || mime.indexOf('jpg') !== -1) {
        ext = 'jpg';
      } else if (mime.indexOf('webp') !== -1) {
        ext = 'webp';
      } else if (mime.indexOf('gif') !== -1) {
        ext = 'gif';
      } else {
        ext = 'png';
      }
      var buf = Buffer.from(base64Data, 'base64');
      var filename = 'media_' + safeSession + '_' + uniqueTag + '.' + ext;
      var outPath = path.join(mediaDir, filename);
      await fs.promises.writeFile(outPath, buf);
      return {
        filePath: outPath,
        filename: filename,
        ext: ext,
        size: buf.length
      };
    }
  }

  // Case 2: Raw base64 string without data prefix
  if (typeof dataOrUrl === 'string' && !dataOrUrl.startsWith('http://') && !dataOrUrl.startsWith('https://') && dataOrUrl.length > 200) {
    try {
      var rawBuf = Buffer.from(dataOrUrl, 'base64');
      var rawFilename = 'media_' + safeSession + '_' + uniqueTag + '.' + ext;
      var rawOutPath = path.join(mediaDir, rawFilename);
      await fs.promises.writeFile(rawOutPath, rawBuf);
      return {
        filePath: rawOutPath,
        filename: rawFilename,
        ext: ext,
        size: rawBuf.length
      };
    } catch (_) {
      // Fall through to remote URL handling
    }
  }

  // Case 3: Remote URL (e.g. https://... from DALL-E or custom provider)
  if (typeof dataOrUrl === 'string' && (dataOrUrl.startsWith('http://') || dataOrUrl.startsWith('https://'))) {
    var urlCheck = await urlSecurity.validateExternalUrl(dataOrUrl, { allowLocalhost: false });
    if (urlCheck.blocked) {
      throw new Error('SSRF Protection: Media download URL blocked (' + urlCheck.reason + ')');
    }
    var currentUrl = dataOrUrl;
    var resp = null;
    for (var hop = 0; hop <= 5; hop++) {
      resp = await fetch(currentUrl, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
      if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
        if (resp.body && typeof resp.body.cancel === 'function') {
          try { await resp.body.cancel(); } catch (cancelErr) { console.debug('[MEDIA] Redirect cancel skipped:', cancelErr ? cancelErr.message : cancelErr); }
        }
        var nextUrl = new URL(resp.headers.get('location'), currentUrl).toString();
        var nextCheck = await urlSecurity.validateExternalUrl(nextUrl, { allowLocalhost: false });
        if (nextCheck.blocked) {
          throw new Error('SSRF Protection: Media redirect URL blocked (' + nextCheck.reason + ')');
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }
    if (!resp || !resp.ok) {
      throw new Error('Failed to download generated media from ' + dataOrUrl + ' (status ' + (resp ? resp.status : 'unknown') + ')');
    }
    var contentType = resp.headers.get('content-type') || '';
    if (contentType.indexOf('video') !== -1) {
      ext = 'mp4';
    } else if (contentType.indexOf('jpeg') !== -1 || contentType.indexOf('jpg') !== -1) {
      ext = 'jpg';
    } else if (contentType.indexOf('webp') !== -1) {
      ext = 'webp';
    } else if (contentType.indexOf('gif') !== -1) {
      ext = 'gif';
    } else {
      ext = 'png';
    }
    var downloadBuf = await urlSecurity.readFetchBodyWithLimit(resp, MAX_REMOTE_MEDIA_BYTES);
    var downloadFilename = 'media_' + safeSession + '_' + uniqueTag + '.' + ext;
    var downloadPath = path.join(mediaDir, downloadFilename);
    await fs.promises.writeFile(downloadPath, downloadBuf);
    return {
      filePath: downloadPath,
      filename: downloadFilename,
      ext: ext,
      size: downloadBuf.length
    };
  }

  // Case 4: Already a local file path inside mediaDir or sandbox
  if (typeof dataOrUrl === 'string' && fs.existsSync(dataOrUrl)) {
    return {
      filePath: dataOrUrl,
      filename: path.basename(dataOrUrl),
      ext: path.extname(dataOrUrl).replace(/^\./, '') || ext,
      size: fs.statSync(dataOrUrl).size
    };
  }

  return null;
}

export async function copyMediaToWorkspace(sourceFilePath, targetRelPath, workspaceFolder) {
  if (!sourceFilePath || !workspaceFolder || !targetRelPath) {
    throw new Error('Source file, target path, and workspace folder are required');
  }
  if (!fs.existsSync(sourceFilePath)) {
    throw new Error('Source media file does not exist: ' + sourceFilePath);
  }
  var safeDest = pathSecurity.resolveSafePath(targetRelPath, workspaceFolder);
  if (!safeDest.safe || !safeDest.canonicalPath) {
    throw new Error(safeDest.error || 'Access denied: target path escapes workspace');
  }
  var destPath = safeDest.canonicalPath;
  var destDir = path.dirname(destPath);
  await fs.promises.mkdir(destDir, { recursive: true });
  await fs.promises.copyFile(sourceFilePath, destPath);
  return destPath;
}
