import { readVerifiedFile } from '../../tools/shared/openVerifiedFile.js';
// mediaAccessService.js
// Handles saving generated/remote media to the active workspace and reading media as data URIs.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as mm from '../../media/mediaManager.js';
import * as mps from './mediaPathSecurity.js';

// Webview resource URLs only work in their originating webview. Resolve the
// managed file on the host before handing it to the native editor.
export async function openMediaImage(rawPath, extensionContext) {
  var file = mps.resolveContainedMediaFile(rawPath, extensionContext, wc.getWorkspaceFolder());
  if (!file || !/\.(png|jpe?g|gif|webp)$/i.test(file)) {
    throw new Error('Image unavailable or outside the permitted media folders.');
  }
  await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), { preview: true });
}

// ==========================================
// SAVE MEDIA TO WORKSPACE
// ==========================================

export async function saveMediaToWorkspace(rawPath, targetRelPath, reqId, extensionContext) {
  var ws = wc.getWorkspaceFolder();
  if (!ws) {
    throw new Error('No workspace folder open in VS Code. Please open a workspace folder first.');
  }
  var mediaFolder = extensionContext && extensionContext.globalStorageUri
    ? path.join(extensionContext.globalStorageUri.fsPath, 'media')
    : mm.getDefaultMediaStoragePath();
  var resolvedSourcePath = '';

  // Persist base64 data URIs or external HTTP(S) downloads into temp media storage first
  if (typeof rawPath === 'string' && rawPath.startsWith('data:')) {
    var savedFromData = await mm.saveMediaFromDataOrUrl(mediaFolder, 'save_' + Date.now(), rawPath);
    if (savedFromData && savedFromData.filePath) {
      resolvedSourcePath = savedFromData.filePath;
    }
  } else if (typeof rawPath === 'string' && (rawPath.startsWith('http://') || rawPath.startsWith('https://')) &&
      rawPath.indexOf('vscode-resource') === -1 && rawPath.indexOf('vscode-cdn') === -1) {
    var savedFromUrl = await mm.saveMediaFromDataOrUrl(mediaFolder, 'download_' + Date.now(), rawPath);
    if (savedFromUrl && savedFromUrl.filePath) {
      resolvedSourcePath = savedFromUrl.filePath;
    }
  } else {
    resolvedSourcePath = mps.resolveContainedMediaFile(rawPath, extensionContext, ws);
    if (!resolvedSourcePath) {
      throw new Error('Access denied: media source must reside inside CodeRun media storage or the active workspace.');
    }
  }

  var targetRel = targetRelPath || path.basename(resolvedSourcePath.split('?')[0]);
  if (!targetRel || targetRel === '.' || targetRel === '/') {
    targetRel = 'assets/' + path.basename(resolvedSourcePath);
  }
  var savedDest = await mm.copyMediaToWorkspace(resolvedSourcePath, targetRel, ws);
  var relDisplay = path.relative(ws, savedDest);

  function onSavedAction(action) {
    if (action === 'Open File') {
      vscode.commands.executeCommand('vscode.open', vscode.Uri.file(savedDest));
    }
  }
  vscode.window.showInformationMessage('Image saved to workspace: ' + relDisplay, 'Open File').then(onSavedAction);

  return {
    type: 'mediaSavedResult',
    success: true,
    path: savedDest,
    relPath: relDisplay,
    sourcePath: rawPath,
    reqId: reqId
  };
}

// ==========================================
// READ MEDIA DATA URI
// ==========================================

function resolveMediaMimeType(resolvedFile) {
  var ext = path.extname(resolvedFile).replace(/^\./, '').toLowerCase() || 'png';
  var mimeMap = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4'
  };
  return mimeMap[ext] || 'image/png';
}

export async function readMediaAsDataUri(reqPath, extensionContext) {
  var ws = wc.getWorkspaceFolder();
  var resolvedFile = mps.resolveContainedMediaFile(reqPath, extensionContext, ws);
  if (!resolvedFile || !fs.existsSync(resolvedFile)) {
    return {
      type: 'mediaDataResult',
      success: false,
      path: reqPath,
      error: 'Access denied or media file not found'
    };
  }
  var mediaStat = await fs.promises.stat(resolvedFile);
  if (!mediaStat.isFile() || mediaStat.size > 20971520) {
    return {
      type: 'mediaDataResult',
      success: false,
      path: reqPath,
      error: 'Media file exceeds 20 MB inline limit (' + mediaStat.size + ' bytes)'
    };
  }
  var fileBuf = await readVerifiedFile(resolvedFile, 20971520, 'media preview');
  var mimeType = resolveMediaMimeType(resolvedFile);
  var dataUri = 'data:' + mimeType + ';base64,' + fileBuf.toString('base64');
  return {
    type: 'mediaDataResult',
    success: true,
    path: reqPath,
    resolvedPath: resolvedFile,
    dataUri: dataUri
  };
}
