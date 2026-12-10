// mediaUriRewriter.js
// Transforms local media paths in events and stored conversations into safe webview URIs.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as ps from '../../tools/pathSecurity.js';
import * as mr from './mediaResultRewriter.js';
import * as mm from '../../media/mediaManager.js';

// ==========================================
// WEBVIEW MEDIA URI TRANSFORMATION
// ==========================================

export function convertPathToWebviewUri(webview, filePath) {
  if (!filePath || typeof filePath !== 'string' || !webview || !webview.asWebviewUri) return filePath;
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
  } catch (err) {
    console.debug('[MEDIA] convertPathToWebviewUri error:', err ? err.message : err);
    return filePath;
  }
}

export function rewriteMarkdownMediaPaths(webview, text) {
  if (!text || typeof text !== 'string' || !webview || !webview.asWebviewUri) return text;
  if (text.indexOf('![') === -1) return text;
  var ws = wc.getWorkspaceFolder();
  function onMarkdownMediaMatch(match, alt, src) {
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
    if (obj.result && typeof obj.result === 'object') {
      mr.rewriteToolResultMedia(webview, obj.result);
    } else if (typeof obj.result === 'string') {
      obj.result = rewriteMarkdownMediaPaths(webview, obj.result);
    }
  } catch (err) {
    console.debug('[MEDIA] convertMediaPathsToWebviewUris error:', err ? err.message : err);
  }
  return obj;
}

export function convertStoredConversationsToWebviewUris(webview, storedRaw) {
  if (!storedRaw || !webview || !webview.asWebviewUri) return storedRaw;
  var wasString = typeof storedRaw === 'string';
  if (wasString && storedRaw.indexOf('"filePath"') === -1 && storedRaw.indexOf('![') === -1) {
    return storedRaw;
  }
  try {
    var convs = wasString ? JSON.parse(storedRaw) : storedRaw;
    if (!Array.isArray(convs)) return storedRaw;
    for (var ci = 0; ci < convs.length; ci++) {
      var conv = convs[ci];
      if (conv && Array.isArray(conv.messages)) {
        for (var mi = 0; mi < conv.messages.length; mi++) {
          convertMediaPathsToWebviewUris(webview, conv.messages[mi]);
        }
      }
    }
    return wasString ? JSON.stringify(convs) : convs;
  } catch (err) {
    console.debug('[MEDIA] convertStoredConversationsToWebviewUris parse error:', err ? err.message : err);
    return storedRaw;
  }
}
