// ==========================================
// PERSISTED TOOL RESULT MEDIA URI REWRITER
// ==========================================

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as ps from '../../tools/pathSecurity.js';
import * as mm from '../../media/mediaManager.js';

// Convert a single local or relative media file path to a safe webview URI string
function toWebviewUriString(webview, filePath) {
  if (!filePath || typeof filePath !== 'string' || !webview || typeof webview.asWebviewUri !== 'function') {
    return filePath;
  }
  var low = filePath.toLowerCase();
  if (low.startsWith('http://') || low.startsWith('https://') || low.startsWith('vscode-webview:') ||
      low.startsWith('vscode-resource:') || low.startsWith('data:') || low.startsWith('blob:')) {
    return filePath;
  }
  var targetPath = filePath;
  if (!path.isAbsolute(targetPath)) {
    var mediaRoot = mm.getDefaultMediaStoragePath();
    if (mediaRoot) {
      var trimmed = targetPath.replace(/\\/g, '/').replace(/^media\//, '');
      targetPath = path.join(mediaRoot, trimmed);
    }
  }
  try {
    return webview.asWebviewUri(vscode.Uri.file(targetPath)).toString();
  } catch (uriErr) {
    console.debug('[MEDIA RESULT] URI conversion fallback:', uriErr ? uriErr.message : uriErr);
    return filePath;
  }
}

// Rewrite local markdown image paths inside text fields to webview URIs
function rewriteMarkdownTextPaths(webview, text) {
  if (!text || typeof text !== 'string' || text.indexOf('![') === -1) return text;
  var ws = wc.getWorkspaceFolder();
  function onResultImageMatch(match, alt, src) {
    var cleanSrc = String(src || '').trim();
    var low = cleanSrc.toLowerCase();
    var isStaleManagedUri = (low.indexOf('vscode-resource') !== -1 || low.indexOf('vscode-cdn') !== -1 || low.startsWith('vscode-webview:')) && low.indexOf('/media/') !== -1;
    if (isStaleManagedUri) {
      var relNorm = cleanSrc.replace(/\\/g, '/');
      var mediaIdx = relNorm.lastIndexOf('/media/');
      cleanSrc = 'media/' + decodeURIComponent(relNorm.slice(mediaIdx + 7).split('?')[0].split('#')[0]);
      low = cleanSrc.toLowerCase();
    } else if (low.startsWith('http://') || low.startsWith('https://') || low.startsWith('vscode-webview:') ||
        low.startsWith('vscode-resource:') || low.startsWith('data:') || low.startsWith('blob:') ||
        cleanSrc.startsWith('#')) {
      return match;
    }
    var targetPath = cleanSrc;
    var normForward = cleanSrc.replace(/\\/g, '/');
    if (!path.isAbsolute(cleanSrc) && !normForward.startsWith('media/') && ws) {
      var safeRel = ps.resolveSafePath(cleanSrc, ws);
      if (safeRel && safeRel.safe && safeRel.canonicalPath) {
        targetPath = safeRel.canonicalPath;
      }
    }
    return '![' + alt + '](' + toWebviewUriString(webview, targetPath) + ')';
  }
  return text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, onResultImageMatch);
}

// Rewrite nested tool_result media objects and markdown fields for chat reload parity
export function rewriteToolResultMedia(webview, toolResultObj) {
  if (!toolResultObj || typeof toolResultObj !== 'object' || !webview || typeof webview.asWebviewUri !== 'function') {
    return toolResultObj;
  }
  if (toolResultObj.media && typeof toolResultObj.media === 'object' && typeof toolResultObj.media.filePath === 'string') {
    toolResultObj.media.webviewUri = toWebviewUriString(webview, toolResultObj.media.filePath);
  }
  if (Array.isArray(toolResultObj.mediaList)) {
    for (var mli = 0; mli < toolResultObj.mediaList.length; mli++) {
      var mlItem = toolResultObj.mediaList[mli];
      if (mlItem && typeof mlItem === 'object' && typeof mlItem.filePath === 'string') {
        mlItem.webviewUri = toWebviewUriString(webview, mlItem.filePath);
      }
    }
  }
  if (typeof toolResultObj.filePath === 'string') {
    toolResultObj.webviewUri = toWebviewUriString(webview, toolResultObj.filePath);
  }
  var textKeys = ['content', 'message', 'result', 'output'];
  for (var i = 0; i < textKeys.length; i++) {
    var k = textKeys[i];
    if (typeof toolResultObj[k] === 'string') {
      toolResultObj[k] = rewriteMarkdownTextPaths(webview, toolResultObj[k]);
    }
  }
  if (toolResultObj.result && typeof toolResultObj.result === 'object') {
    rewriteToolResultMedia(webview, toolResultObj.result);
  }
  return toolResultObj;
}
