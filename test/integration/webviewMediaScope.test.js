import * as ma from '../../src/extension/manager/media/mediaAccessService.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs';
import * as pa from 'node:path';
import * as os from 'node:os';
import * as vscode from 'vscode';
import * as html from '../../src/extension/main/html-manager.js';
import * as mm from '../../src/extension/media/mediaManager.js';
import * as mu from '../../src/extension/manager/media/mediaUriRewriter.js';
import * as mr from '../../src/extension/manager/media/mediaResultRewriter.js';

async function checkScope() {
  var root = fs.realpathSync.native(fs.mkdtempSync(pa.join(os.tmpdir(), 'webview-media-')));
  var workspace = pa.join(root, 'work');
  var storage = pa.join(root, 'storage');
  var media = pa.join(storage, 'media');
  var original = vscode.workspace.workspaceFolders;
  function asWebviewUri(uri) {
    return 'view:' + uri.fsPath;
  }
  try {
    fs.mkdirSync(workspace);
    fs.mkdirSync(media, { recursive: true });
    mm.setDefaultMediaStoragePath(media);
    vscode.workspace.workspaceFolders = [{ uri: vscode.Uri.file(workspace) }];
    var roots = html.getWebviewLocalResourceRoots(vscode.Uri.file(root), { globalStorageUri: vscode.Uri.file(storage) });
    var paths = new Set();
    for (var uri of roots) paths.add(uri.fsPath);
    at.deepEqual(paths, new Set([pa.join(root, 'src', 'UI'), pa.join(root, 'icons'), media,
      pa.join(os.tmpdir(), 'coderun-agent', 'media')]));
    var view = { asWebviewUri };
    var png = pa.join(workspace, 'logo.png');
    fs.copyFileSync('icons/logo.png', png);
    at.match(mu.convertPathToWebviewUri(view, png), /^data:image\/png;base64,/);
    var result = { media: { filePath: 'media/screenshot.png' } };
    mr.rewriteToolResultMedia(view, result);
    at.equal(result.media.webviewUri, 'view:' + pa.join(media, 'screenshot.png'));
    at.equal(mu.convertPathToWebviewUri(view, '../private.json'), '');
    at.equal(mu.convertPathToWebviewUri(view, pa.join(storage, 'chats', 'private.json')), '');
    var ctx = { globalStorageUri: vscode.Uri.file(storage) };
    at.equal((await ma.readMediaAsDataUri(png, ctx)).success, true);
    var unrelated = pa.join(root, 'other-extension', 'media', 'other.png');
    fs.mkdirSync(pa.dirname(unrelated), { recursive: true });
    fs.copyFileSync(png, unrelated);
    at.equal((await ma.readMediaAsDataUri(unrelated, ctx)).success, false);
    fs.writeFileSync(png, 'plain text');
    at.equal((await ma.readMediaAsDataUri(png, ctx)).success, false);
    at.equal(mu.convertPathToWebviewUri(view, png), '');
  } finally {
    vscode.workspace.workspaceFolders = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
ts.test('webview limits roots and converts only verified workspace previews and managed media', checkScope);
