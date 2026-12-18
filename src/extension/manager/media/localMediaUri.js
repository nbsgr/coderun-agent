import * as pa from 'node:path';
import * as os from 'node:os';
import * as vscode from 'vscode';
import * as mm from '../../media/mediaManager.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import { readWorkspacePreview } from '../../repository/media/readWorkspacePreview.js';

function inside(root, target) {
  var rel = pa.relative(root, target);
  return rel && !pa.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + pa.sep);
}

// Keep managed media on webview URIs. Workspace previews never grant directory access.
export function localMediaUri(webview, filePath) {
  var base = mm.getDefaultMediaStoragePath();
  var media = base && (pa.basename(base) === 'media' ? base : pa.join(base, 'media'));
  var target = filePath;
  if (!pa.isAbsolute(target)) {
    if (!media) return filePath;
    target = pa.resolve(media, target.replace(/^media[\\/]/, ''));
    if (!inside(media, target)) return '';
  }
  if ((media && inside(media, target)) || inside(pa.join(os.tmpdir(), 'coderun-agent', 'media'), target)) {
    return webview.asWebviewUri(vscode.Uri.file(target)).toString();
  }
  var roots = [];
  var active = wc.getWorkspaceFolder();
  if (active) roots.push(active);
  for (var folder of vscode.workspace?.workspaceFolders || []) {
    if (folder.uri?.scheme === 'file') roots.push(folder.uri.fsPath);
  }
  for (var root of roots) {
    if (inside(root, target)) return readWorkspacePreview(target);
  }
  return '';
}
