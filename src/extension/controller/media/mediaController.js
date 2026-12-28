// mediaController.js
// Pure controller routing workspace media export and media data URI read requests.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as ma from '../../manager/media/mediaAccessService.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// MEDIA ACCESS CONTROLLER
// ==========================================

export async function handleOpenMediaImage(message, extensionContext) {
  try {
    await ma.openMediaImage(message.filePath, extensionContext);
  } catch (error) {
    vscode.window.showErrorMessage('Could not open image: ' + error.message);
  }
}

export async function handleSaveMediaToWorkspace(message, webview, extensionContext) {
  if (!message) return;
  var rawPath = message.sourcePath || message.filePath || '';
  if (!rawPath) return;

  try {
    var payload = await ma.saveMediaToWorkspace(rawPath, message.targetRelPath, message.reqId, extensionContext);
    wr.postWebviewMessage(webview, payload, '[MEDIA]');
  } catch (err) {
    vscode.window.showErrorMessage('Failed to save media: ' + err.message);
    wr.postWebviewMessage(webview, {
      type: 'mediaSavedResult',
      success: false,
      error: err.message,
      sourcePath: rawPath,
      reqId: message.reqId
    }, '[MEDIA]');
  }
}

export async function handleGetMediaData(message, webview, extensionContext) {
  if (!message) return;
  var reqPath = message.path || message.filePath || '';
  if (!reqPath) return;

  try {
    var resultPayload = await ma.readMediaAsDataUri(reqPath, extensionContext);
    wr.postWebviewMessage(webview, resultPayload, '[MEDIA]');
  } catch (readErr) {
    wr.postWebviewMessage(webview, {
      type: 'mediaDataResult',
      success: false,
      path: reqPath,
      error: readErr ? readErr.message : 'Failed to read media'
    }, '[MEDIA]');
  }
}
