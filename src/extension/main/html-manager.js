// html-manager.js (extension side)
// Synchronously builds and returns the Webview HTML template with secure CSP,
// modular CSS stylesheets, and unified ES module bootstrap.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { getWorkspaceFolder } from '../context/workspace/workspaceContext.js';
import * as config from '../agents/config/config.js';
import * as mediaManager from '../media/mediaManager.js';

var MODULAR_STYLE_PATHS = [
  ['base', 'reset.css'],
  ['base', 'theme.css'],
  ['dashboard', 'shell.css'],
  ['chats', 'messages.css'],
  ['chats', 'welcomeScreen.css'],
  ['voiceMedia', 'ttsAndMedia.css'],
  ['permissions', 'permissionsAndQuestions.css'],
  ['tools', 'toolAndTerminalCards.css'],
  ['diffs', 'diffsAndCheckpoints.css'],
  ['traces', 'traces.css'],
  ['settings', 'settings.css'],
  ['rules', 'rules.css'],
  ['mcp', 'mcp.css'],
  ['subagents', 'subagentPanel.css'],
  ['shortcuts', 'shortcuts.css']
];

export function getNonce() {
  return crypto.randomBytes(16).toString('hex');
}

export function safeJsonForHtml(val) {
  var serialized = JSON.stringify(val);
  if (serialized === undefined) return 'null';
  return serialized
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function getWebviewLocalResourceRoots(extensionUri, ctx) {
  var roots = [
    vscode.Uri.file(path.join(extensionUri.fsPath, 'src')),
    vscode.Uri.file(path.join(extensionUri.fsPath, 'src', 'UI')),
    vscode.Uri.file(path.join(extensionUri.fsPath, 'icons')),
    extensionUri
  ];
  if (ctx && ctx.globalStorageUri) {
    roots.push(ctx.globalStorageUri);
    roots.push(vscode.Uri.file(path.join(ctx.globalStorageUri.fsPath, 'media')));
  }
  var defStorage = mediaManager.getDefaultMediaStoragePath();
  if (defStorage) {
    roots.push(vscode.Uri.file(defStorage));
    roots.push(vscode.Uri.file(path.join(defStorage, 'media')));
  }
  roots.push(vscode.Uri.file(path.join(os.tmpdir(), 'coderun-agent', 'media')));
  var ws = getWorkspaceFolder();
  if (ws) {
    roots.push(vscode.Uri.file(ws));
  }
  if (vscode.workspace && vscode.workspace.workspaceFolders) {
    for (var i = 0; i < vscode.workspace.workspaceFolders.length; i++) {
      roots.push(vscode.workspace.workspaceFolders[i].uri);
    }
  }
  return roots;
}

export function getWebviewHtml(webview, extensionUri, extensionContext) {
  var uiPath = path.join(extensionUri.fsPath, 'src', 'UI');
  var stylesPath = path.join(uiPath, 'styles');
  var iconsPath = path.join(extensionUri.fsPath, 'icons');
  var nonce = getNonce();
  var cb = Date.now();

  var styleLinks = [];
  for (var i = 0; i < MODULAR_STYLE_PATHS.length; i++) {
    var relSegs = MODULAR_STYLE_PATHS[i];
    var cssUri = webview.asWebviewUri(vscode.Uri.file(path.join(stylesPath, relSegs[0], relSegs[1]))).toString() + '?cb=' + cb;
    styleLinks.push('  <link rel="stylesheet" href="' + cssUri + '">');
  }

  var mainJs = webview.asWebviewUri(vscode.Uri.file(path.join(uiPath, 'main.js'))).toString() + '?cb=' + cb;
  var botAvatarUri = webview.asWebviewUri(vscode.Uri.file(path.join(iconsPath, 'bot-avatar.jpg'))).toString();
  var logoUri = webview.asWebviewUri(vscode.Uri.file(path.join(iconsPath, 'logo.png'))).toString();
  var userAvatarUri = webview.asWebviewUri(vscode.Uri.file(path.join(iconsPath, 'user-avatar.svg'))).toString();

  var mediaDirPath = '';
  var mediaRootUri = '';
  if (extensionContext && extensionContext.globalStorageUri) {
    var mediaDiskFolder = path.join(extensionContext.globalStorageUri.fsPath, 'media');
    mediaDirPath = mediaDiskFolder;
    mediaRootUri = webview.asWebviewUri(vscode.Uri.file(mediaDiskFolder)).toString();
  }

  var workspaceFolder = getWorkspaceFolder();
  var cfg = config.getConfig();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data: blob:; media-src ${webview.cspSource} https: data: blob:; font-src ${webview.cspSource} https:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' 'strict-dynamic'; connect-src https: http:;">
  <title>CodeRun Agent</title>
  <style>
    html, body {
      width: 100% !important;
      height: 100% !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
    }
    #app {
      width: 100% !important;
      height: 100% !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
    }
  </style>
${styleLinks.join('\n')}
</head>
<body>
  <div id="app"></div>

  <script nonce="${nonce}">
    window.CODERUN_CONFIG = ${safeJsonForHtml({ provider: cfg.provider, baseUrl: cfg.baseUrl, model: cfg.model })};
    window.WORKSPACE_FOLDER = ${safeJsonForHtml(workspaceFolder)};
    window.CODERUN_BOT_AVATAR = ${safeJsonForHtml(botAvatarUri)};
    window.CODERUN_LOGO_URI = ${safeJsonForHtml(logoUri)};
    window.CODERUN_USER_AVATAR = ${safeJsonForHtml(userAvatarUri)};
    window.CODERUN_MEDIA_DIR_PATH = ${safeJsonForHtml(mediaDirPath)};
    window.CODERUN_MEDIA_ROOT_URI = ${safeJsonForHtml(mediaRootUri)};
    window.VSCODE = true;
    try {
      var vscode = acquireVsCodeApi();
      window.VSCODE_API = vscode;
      window.vscode = vscode;
      console.log("[CODERUN WEBVIEW] VS Code API acquired");
    } catch(e) {
      console.error("[CODERUN WEBVIEW] Failed to acquire VS Code API:", e);
    }
  </script>

  <script nonce="${nonce}" type="module">
    import { bootstrapWebview } from "${mainJs}";
    try {
      bootstrapWebview();
    } catch (bootErr) {
      console.error("[CODERUN WEBVIEW] Bootstrap error:", bootErr);
      var appEl = document.getElementById('app');
      if (appEl) {
        appEl.innerHTML = '<div style="color:#f85149;padding:16px;font-family:monospace;">Error loading CodeRun UI: ' + String(bootErr && bootErr.message ? bootErr.message : bootErr) + '</div>';
      }
    }
  </script>
</body>
</html>`;
}
