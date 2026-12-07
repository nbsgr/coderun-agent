// hostNavigationService.js
// Handles VS Code host actions: opening safe files, external URLs, alerts, and workspace folder.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as ps from '../../tools/pathSecurity.js';
import * as us from '../../tools/urlSecurity.js';
import * as rl from '../../context/workspace/rulesLoader.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// HOST FILE, URL & WORKSPACE ACTIONS
// ==========================================

export function openSafeWorkspaceFile(filePath) {
  if (!filePath) return;
  var wsPath = wc.getWorkspaceFolder();
  var paths = rl.getRulesPaths(wsPath);
  if (filePath === paths.globalPath) {
    vscode.workspace.openTextDocument(filePath).then(function onOpenDoc(doc) {
      vscode.window.showTextDocument(doc);
    }, function onOpenDocErr(err) {
      console.error('[HOST] Failed to open global rules file:', err);
    });
    return;
  }
  var safe = ps.resolveSafePath(filePath, wsPath);
  if (safe.safe) {
    vscode.workspace.openTextDocument(safe.canonicalPath).then(function onOpenDoc(doc) {
      vscode.window.showTextDocument(doc);
    }, function onOpenDocErr(err) {
      console.error('[HOST] Failed to open file:', err);
    });
  } else {
    console.warn('[HOST] Blocked unsafe openFile path:', filePath, safe.error);
  }
}

export function showHostAlert(messageText) {
  if (messageText) {
    vscode.window.showErrorMessage(messageText);
  }
}

export function openSafeExternalUrl(rawUrl) {
  if (!rawUrl) return;
  if (!us.isSafeExternalSchemeUrl(rawUrl)) {
    console.warn('[HOST] Blocked unsafe external URL scheme:', rawUrl);
    return;
  }
  try {
    var openPromise = vscode.env.openExternal(vscode.Uri.parse(rawUrl));
    if (openPromise && typeof openPromise.catch === 'function') {
      openPromise.catch(function onOpenExtReject(openErr) {
        console.warn('[HOST] Could not open external URL:', openErr ? openErr.message : openErr);
      });
    }
  } catch (openErr) {
    console.warn('[HOST] Could not open external URL:', openErr ? openErr.message : openErr);
  }
}

export function sendWorkspaceFolder(webview) {
  wr.postWebviewMessage(webview, { type: 'workspaceFolder', path: wc.getWorkspaceFolder() }, '[HOST]');
}
