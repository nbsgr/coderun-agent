// mediahandler.js (extension side)
// Handles media requests from UI: workspace copying, base64 resolution,
// and markdown/JSON media URI transformations.
// Strict traditional function declarations only

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getWorkspaceFolder } from '../context/workspaceContext.js';
import * as mediaManager from '../media/mediaManager.js';
import * as pathSecurity from '../tools/pathSecurity.js';

function getAllowedMediaRoots(extensionContext) {
  var roots = [];
  var mediaFolder = extensionContext && extensionContext.globalStorageUri
    ? path.join(extensionContext.globalStorageUri.fsPath, 'media')
    : mediaManager.getDefaultMediaStoragePath();
  if (mediaFolder) roots.push(mediaFolder);
  var defStorage = mediaManager.getDefaultMediaStoragePath();
  if (defStorage && roots.indexOf(defStorage) === -1) roots.push(defStorage);

  if (extensionContext && extensionContext.globalStorageUri) {
    try {
      var globalStorageParent = path.dirname(extensionContext.globalStorageUri.fsPath);
      if (globalStorageParent && fs.existsSync(globalStorageParent)) {
        var siblings = fs.readdirSync(globalStorageParent);
        for (var si = 0; si < siblings.length; si++) {
          var siblingMedia = path.join(globalStorageParent, siblings[si], 'media');
          if (fs.existsSync(siblingMedia)) {
            roots.push(siblingMedia);
          }
        }
      }
    } catch (sibErr) {
      console.debug('[MEDIA] Sibling media root scan skipped:', sibErr ? sibErr.message : sibErr);
    }
  }

  var canonicalRoots = [];
  for (var ri = 0; ri < roots.length; ri++) {
    try {
      if (roots[ri] && fs.existsSync(roots[ri])) {
        canonicalRoots.push(fs.realpathSync(roots[ri]));
      }
    } catch (realErr) {
      console.debug('[MEDIA] Media root realpath skipped:', realErr ? realErr.message : realErr);
    }
  }
  return { mediaFolder: mediaFolder, canonicalRoots: canonicalRoots };
}

function isCanonicalPathUnderRoot(targetReal, rootReal) {
  var normTarget = pathSecurity.normalizeSeparators(targetReal);
  var normRoot = pathSecurity.normalizeSeparators(rootReal);
  if (process.platform === 'win32') {
    normTarget = normTarget.toLowerCase();
    normRoot = normRoot.toLowerCase();
  }
  var prefix = normRoot.endsWith('/') ? normRoot : normRoot + '/';
  return normTarget === normRoot || normTarget.startsWith(prefix);
}

function resolveContainedMediaFile(rawPath, extensionContext, wsFolder) {
  var rootInfo = getAllowedMediaRoots(extensionContext);
  var candidates = [];

  if (rawPath && typeof rawPath === 'string') {
    candidates.push(rawPath);
    var decoded = '';
    try {
      decoded = decodeURIComponent(rawPath.split('?')[0].split('#')[0]);
    } catch (_) {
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
      if (wsFolder) {
        var wsCheck = pathSecurity.resolveSafePath(realCand, wsFolder);
        if (wsCheck.safe && wsCheck.canonicalPath) {
          return wsCheck.canonicalPath;
        }
      }
    } catch (candErr) {
      console.debug('[MEDIA] Media candidate check skipped:', candErr ? candErr.message : candErr);
    }
  }
  return '';
}

export function convertPathToWebviewUri(webview, filePath) {
  if (!filePath || typeof filePath !== 'string' || !webview || !webview.asWebviewUri) return filePath;
  try {
    return webview.asWebviewUri(vscode.Uri.file(filePath)).toString();
  } catch (err) {
    console.debug('[MEDIA] convertPathToWebviewUri error:', err ? err.message : err);
    return filePath;
  }
}

export function rewriteMarkdownMediaPaths(webview, text) {
  if (!text || typeof text !== 'string' || !webview || !webview.asWebviewUri) return text;
  var ws = getWorkspaceFolder();
  function onMarkdownMediaMatch(match, alt, src) {
    var cleanSrc = String(src || '').trim();
    var low = cleanSrc.toLowerCase();
    if (low.startsWith('http://') || low.startsWith('https://') || low.startsWith('vscode-webview:') ||
        low.startsWith('vscode-resource:') || low.startsWith('data:') || low.startsWith('blob:') ||
        cleanSrc.startsWith('#')) {
      return match;
    }
    var targetPath = cleanSrc;
    if (!path.isAbsolute(cleanSrc) && ws) {
      var safeRel = pathSecurity.resolveSafePath(cleanSrc, ws);
      if (safeRel.safe && safeRel.canonicalPath) {
        targetPath = safeRel.canonicalPath;
      }
    }
    var webviewUri = convertPathToWebviewUri(webview, targetPath);
    return '![' + alt + '](' + webviewUri + ')';
  }
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, onMarkdownMediaMatch);
}

export function convertMediaPathsToWebviewUris(webview, obj) {
  if (!obj || typeof obj !== 'object') return obj;
  try {
    var mediaObj = obj.media || (obj.message && obj.message.media) || obj;
    if (mediaObj && mediaObj.filePath && typeof mediaObj.filePath === 'string') {
      mediaObj.webviewUri = convertPathToWebviewUri(webview, mediaObj.filePath);
    }
    if (obj.filePath && typeof obj.filePath === 'string') {
      obj.webviewUri = convertPathToWebviewUri(webview, obj.filePath);
    }
    if (obj.media && typeof obj.media === 'object') {
      if (obj.media.filePath && typeof obj.media.filePath === 'string') {
        obj.media.webviewUri = convertPathToWebviewUri(webview, obj.media.filePath);
      }
    }
    if (obj.message && typeof obj.message === 'object') {
      if (obj.message.media && typeof obj.message.media.filePath === 'string') {
        obj.message.media.webviewUri = convertPathToWebviewUri(webview, obj.message.media.filePath);
      }
      if (typeof obj.message.content === 'string') {
        obj.message.content = rewriteMarkdownMediaPaths(webview, obj.message.content);
      }
    }
    if (typeof obj.content === 'string') {
      obj.content = rewriteMarkdownMediaPaths(webview, obj.content);
    }
    if (typeof obj.full_content === 'string') {
      obj.full_content = rewriteMarkdownMediaPaths(webview, obj.full_content);
    }
    if (typeof obj.output === 'string') {
      obj.output = rewriteMarkdownMediaPaths(webview, obj.output);
    }
  } catch (err) {
    console.debug('[MEDIA] convertMediaPathsToWebviewUris error:', err ? err.message : err);
  }
  return obj;
}

export function convertStoredConversationsToWebviewUris(webview, storedRaw) {
  if (!storedRaw || !webview || !webview.asWebviewUri) return storedRaw;
  if (typeof storedRaw === 'string' && storedRaw.indexOf('"filePath"') === -1 && storedRaw.indexOf('![') === -1) {
    return storedRaw;
  }
  try {
    var convs = typeof storedRaw === 'string' ? JSON.parse(storedRaw) : storedRaw;
    if (!Array.isArray(convs)) return storedRaw;
    for (var ci = 0; ci < convs.length; ci++) {
      var conv = convs[ci];
      if (conv && Array.isArray(conv.messages)) {
        for (var mi = 0; mi < conv.messages.length; mi++) {
          convertMediaPathsToWebviewUris(webview, conv.messages[mi]);
        }
      }
    }
    return JSON.stringify(convs);
  } catch (err) {
    console.debug('[MEDIA] convertStoredConversationsToWebviewUris parse error:', err ? err.message : err);
    return storedRaw;
  }
}

export async function handleSaveMediaToWorkspace(message, webview, extensionContext) {
  if (!message) return;
  var rawPath = message.sourcePath || message.filePath || '';
  if (!rawPath) return;

  try {
    var ws = getWorkspaceFolder();
    if (!ws) throw new Error('No workspace folder open in VS Code. Please open a workspace folder first.');
    var mediaFolder = extensionContext && extensionContext.globalStorageUri ? path.join(extensionContext.globalStorageUri.fsPath, 'media') : mediaManager.getDefaultMediaStoragePath();
    var resolvedSourcePath = '';

    if (typeof rawPath === 'string' && rawPath.startsWith('data:')) {
      var savedFromData = await mediaManager.saveMediaFromDataOrUrl(mediaFolder, 'save_' + Date.now(), rawPath);
      if (savedFromData && savedFromData.filePath) {
        resolvedSourcePath = savedFromData.filePath;
      }
    } else if (typeof rawPath === 'string' && (rawPath.startsWith('http://') || rawPath.startsWith('https://')) && rawPath.indexOf('vscode-resource') === -1 && rawPath.indexOf('vscode-cdn') === -1) {
      var savedFromUrl = await mediaManager.saveMediaFromDataOrUrl(mediaFolder, 'download_' + Date.now(), rawPath);
      if (savedFromUrl && savedFromUrl.filePath) {
        resolvedSourcePath = savedFromUrl.filePath;
      }
    } else {
      resolvedSourcePath = resolveContainedMediaFile(rawPath, extensionContext, ws);
      if (!resolvedSourcePath) {
        throw new Error('Access denied: media source must reside inside CodeRun media storage or the active workspace.');
      }
    }

    var targetRel = message.targetRelPath || path.basename(resolvedSourcePath.split('?')[0]);
    if (!targetRel || targetRel === '.' || targetRel === '/') {
      targetRel = 'assets/' + path.basename(resolvedSourcePath);
    }
    var savedDest = await mediaManager.copyMediaToWorkspace(resolvedSourcePath, targetRel, ws);
    var relDisplay = path.relative(ws, savedDest);

    function onSavedAction(action) {
      if (action === 'Open File') {
        vscode.commands.executeCommand('vscode.open', vscode.Uri.file(savedDest));
      }
    }
    vscode.window.showInformationMessage('Image saved to workspace: ' + relDisplay, 'Open File').then(onSavedAction);

    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'mediaSavedResult',
        success: true,
        path: savedDest,
        relPath: relDisplay,
        sourcePath: rawPath,
        reqId: message.reqId
      });
    }
  } catch (err) {
    vscode.window.showErrorMessage('Failed to save media: ' + err.message);
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'mediaSavedResult',
        success: false,
        error: err.message,
        sourcePath: rawPath,
        reqId: message.reqId
      });
    }
  }
}

export async function handleGetMediaData(message, webview, extensionContext) {
  if (!message) return;
  var reqPath = message.path || message.filePath || '';
  if (!reqPath) return;

  try {
    var ws = getWorkspaceFolder();
    var resolvedFile = resolveContainedMediaFile(reqPath, extensionContext, ws);
    if (resolvedFile && fs.existsSync(resolvedFile)) {
      var fileBuf = await fs.promises.readFile(resolvedFile);
      var ext = path.extname(resolvedFile).replace(/^\./, '').toLowerCase() || 'png';
      var mimeType = 'image/png';
      if (ext === 'jpg' || ext === 'jpeg') {
        mimeType = 'image/jpeg';
      } else if (ext === 'webp') {
        mimeType = 'image/webp';
      } else if (ext === 'gif') {
        mimeType = 'image/gif';
      } else if (ext === 'mp4') {
        mimeType = 'video/mp4';
      }
      var dataUri = 'data:' + mimeType + ';base64,' + fileBuf.toString('base64');
      if (webview && typeof webview.postMessage === 'function') {
        webview.postMessage({
          type: 'mediaDataResult',
          success: true,
          path: reqPath,
          resolvedPath: resolvedFile,
          dataUri: dataUri
        });
      }
    } else if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'mediaDataResult',
        success: false,
        path: reqPath,
        error: 'Access denied or media file not found'
      });
    }
  } catch (readErr) {
    if (webview && typeof webview.postMessage === 'function') {
      webview.postMessage({
        type: 'mediaDataResult',
        success: false,
        path: reqPath,
        error: readErr ? readErr.message : 'Failed to read media'
      });
    }
  }
}
