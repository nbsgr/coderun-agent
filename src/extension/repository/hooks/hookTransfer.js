// ==========================================
// EXPORT DEFINITIONS ONLY. IMPORT AS DISABLED COPIES.
// ==========================================
import * as vs from 'vscode';
import * as fs from 'node:fs/promises';
import * as cr from 'node:crypto';
import * as hs from './hookStore.js';
import * as hv from '../../manager/hooks/hookValidator.js';

export async function transfer(action, root) {
  if (!vs.workspace.isTrusted) throw new Error('Trust the workspace before transferring hooks.');
  var hooks = hs.read(root);
  var before = JSON.stringify(hooks);
  var filters = { JSON: ['json'] };
  if (action === 'export') {
    var file = await vs.window.showSaveDialog({ filters, title: 'Export hook definitions without approvals' });
    if (file) await vs.workspace.fs.writeFile(file, Buffer.from(JSON.stringify({ version: 1, hooks }, null, 2)));
    return;
  }
  var files = await vs.window.showOpenDialog({ filters, canSelectMany: false, title: 'Import disabled hooks' });
  if (!files?.length) return;
  var path = files[0].fsPath;
  if ((await fs.stat(path)).size > 262144) throw new Error('Hook file exceeds 256 KiB.');
  var data = JSON.parse(await fs.readFile(path, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.hooks)) throw new Error('Expected a version 1 hook file.');
  for (var hook of data.hooks) hooks.push(hv.validate({ ...hook, id: 'hook_' + cr.randomUUID(), enabled: false }));
  hs.write(root, hooks, before);
}
