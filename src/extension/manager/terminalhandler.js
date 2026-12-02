// terminalhandler.js (extension side)
// Handles direct terminal executions, file opening, and workspace folder queries
// Strict traditional function declarations only

import * as vscode from 'vscode';
import * as terminalManager from '../tools/terminalManager.js';
import * as pathSecurity from '../tools/pathSecurity.js';
import * as urlSecurity from '../tools/urlSecurity.js';
import * as rulesLoader from '../context/rulesLoader.js';
import { getWorkspaceFolder } from '../context/workspaceContext.js';

export function handleRunInTerminal(message) {
  if (!message || typeof message !== 'object') return;
  var cmdText = message.text || message.command || '';
  if (!String(cmdText).trim()) return;
  var wsPath = getWorkspaceFolder();
  var sessionId = message.sessionId || message.conversationId || 'default';
  terminalManager.executeCommand(String(cmdText), 30, false, undefined, sessionId, wsPath).catch(function onRunTermErr(err) {
    console.error('[TERMINAL] Direct runInTerminal error:', err ? err.message : err);
  });
}

export function handleOpenFile(message) {
  if (!message || typeof message !== 'object' || !message.path) return;
  var wsPath = getWorkspaceFolder();
  var paths = rulesLoader.getRulesPaths(wsPath);
  if (message.path === paths.globalPath) {
    vscode.workspace.openTextDocument(message.path).then(function onOpenDoc(doc) {
      vscode.window.showTextDocument(doc);
    }, function onOpenDocErr(err) {
      console.error('[TERMINAL] Failed to open global rules file:', err);
    });
    return;
  }
  var safe = pathSecurity.resolveSafePath(message.path, wsPath);
  if (safe.safe) {
    vscode.workspace.openTextDocument(safe.canonicalPath).then(function onOpenDoc(doc) {
      vscode.window.showTextDocument(doc);
    }, function onOpenDocErr(err) {
      console.error('[TERMINAL] Failed to open file:', err);
    });
  } else {
    console.warn('[TERMINAL] Blocked unsafe openFile path:', message.path, safe.error);
  }
}

export function handleShowAlert(message) {
  if (message && message.message) {
    vscode.window.showErrorMessage(message.message);
  }
}

export function handleOpenExternal(message) {
  if (!message || !message.url) return;
  if (!urlSecurity.isSafeExternalSchemeUrl(message.url)) {
    console.warn('[TERMINAL] Blocked unsafe external URL scheme:', message.url);
    return;
  }
  try {
    var openPromise = vscode.env.openExternal(vscode.Uri.parse(message.url));
    if (openPromise && typeof openPromise.catch === 'function') {
      openPromise.catch(function onOpenExtReject(openErr) {
        console.warn('[TERMINAL] Could not open external URL:', openErr ? openErr.message : openErr);
      });
    }
  } catch (openErr) {
    console.warn('[TERMINAL] Could not open external URL:', openErr ? openErr.message : openErr);
  }
}

export function handleRequestWorkspaceFolder(webview) {
  if (webview && typeof webview.postMessage === 'function') {
    webview.postMessage({ type: 'workspaceFolder', path: getWorkspaceFolder() });
  }
}
