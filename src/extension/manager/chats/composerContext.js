import * as vs from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as ins from '../../context/workspace/projectInstructions.js';
import * as env from '../../environment/doctor.js';
import * as th from '../../tools/shared/toolHelpers.js';
import * as tm from '../../tools/terminalManager.js';
import * as picker from '../browser/elementPicker.js';
import * as browser from '../vscodeBrowserToolsManager.js';
import * as red from '../traces/traceRedactor.js';
import * as te from '../agent/tokenEstimator.js';
import * as cf from '../../agents/config/config.js';

var contexts = ['file','folder','selection','problems','terminal','symbol','git','diff','browser','element','project','skill','rules','hardware'];
var commands = { summarize: 'Summarize the conversation, remaining work and verified evidence. Do not edit files.', explain: 'Explain the selected code in simple terms with an example. Do not edit files.',
  review: 'Review the changes and report findings without editing.', test: 'Run relevant project tests and explain failures.',
  build: 'Build the project and verify the result.', fix: 'Diagnose and fix the reported issue, then verify it.' };

function selectedPath(root, uri) {
  if (!uri || uri.scheme !== 'file') throw new Error('Select a local workspace file.');
  var relative = path.relative(root, uri.fsPath);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Select a path inside the current workspace.');
  return th.resolveToolPath(root, relative);
}

async function capture(name, root, id, context) {
  var editor = vs.window.activeTextEditor;
  if (name === 'hardware') {
    var cfg = await cf.getProviderConfigWithKey(context);
    return env.runtimeResources(cfg?.provider === 'ollama' ? cfg.baseUrl : '');
  }
  if (!root) throw new Error('Open a workspace to inspect project context.');
  if (vs.workspace.isTrusted === false) throw new Error('Workspace context is unavailable in Restricted Mode.');
  if (name === 'project' || name === 'doctor') return env.inspect(root, { config: await cf.getProviderConfigWithKey(context) });
  if (name === 'rules') return [await ins.scoped(root), editor && await ins.scoped(root, selectedPath(root, editor.document.uri))].join('\n');
  if (name === 'selection') {
    selectedPath(root, editor?.document.uri);
    return editor.document.getText(editor.selection);
  }
  if (name === 'file' || name === 'folder') {
    var files = await vs.window.showOpenDialog({ defaultUri: vs.Uri.file(root), canSelectFiles: name === 'file', canSelectFolders: name === 'folder', canSelectMany: false });
    if (!files?.length) return;
    var target = selectedPath(root, files[0]);
    if (name === 'folder') return target + '\n' + (await fs.readdir(target)).join('\n');
    var document = await vs.workspace.openTextDocument(files[0]);
    return path.relative(root, target) + '\n' + document.getText();
  }
  if (name === 'problems') {
    var rows = [];
    for (var [uri, diagnostics] of vs.languages.getDiagnostics()) {
      if (vs.workspace.getWorkspaceFolder(uri)?.uri.fsPath !== root) continue;
      for (var d of diagnostics) rows.push(path.relative(root, uri.fsPath) + ':' + (d.range.start.line + 1) + ' ' + d.message);
    }
    return rows;
  }
  if (name === 'symbol') {
    var query = await vs.window.showInputBox({ prompt: 'Workspace symbol' });
    if (!query) return;
    var items = [];
    for (var sym of await vs.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', query) || []) {
      if (vs.workspace.getWorkspaceFolder(sym.location.uri)?.uri.fsPath === root) items.push(sym.name + ' ' + sym.location.uri.fsPath + ':' + (sym.location.range.start.line + 1));
    }
    return items;
  }
  if (name === 'terminal') {
    var choice = await vs.window.showQuickPick(['Main','Background']);
    if (!choice) return;
    var state = await tm.getTerminalState(id, { background: choice === 'Background' });
    return red.redactSensitiveData([state.output || state.stdout, state.stderr].join('\n'));
  }
  if (name === 'git' || name === 'diff') {
    var api = vs.extensions.getExtension('vscode.git')?.exports?.getAPI?.(1);
    var repo = api?.getRepository(vs.Uri.file(root));
    if (!repo) throw new Error('Open a Git repository first.');
    if (name === 'diff') return await repo.diff(true) + '\n' + await repo.diff(false);
    var changes = [];
    for (var change of [...repo.state.indexChanges,...repo.state.workingTreeChanges]) changes.push({ path: change.uri.fsPath, status: change.status });
    return changes;
  }
  if (name === 'element') return picker.select(root, id);
  if (name === 'browser') {
    var page = await browser.readPageContent(null, false);
    return { title: page.title, text: page.bodyText };
  }
}

export async function menu(root) {
  var rows = [
    ['/explain', 'Explain code with a simple example'], ['/review', 'Review changes without editing'], ['/test', 'Run project checks and explain failures'],
    ['/fix', 'Diagnose, repair and verify an issue'], ['/build', 'Build the project and verify it'], ['/summarize', 'Summarize progress and remaining work'],
    ['/doctor', 'Inspect project requirements and local tools'], ['/skills', 'Enable or disable installed skills'],
    ['/learn', 'Toggle learning explanations for this chat'], ['/branch', 'Start a new chat from a completed reply'],
    ['/steer', 'Redirect the current run at its next safe step'], ['/queue', 'Send a follow-up after this run finishes']
  ];
  for (var item of await ins.catalog(root, 'commands')) rows.push(['/' + item.name, item.description]);
  for (var name of contexts) if (name !== 'skill') rows.push(['@' + name, 'Preview ' + name + ' context before sending']);
  if (vs.workspace.workspaceFolders?.length) rows.push(['@workspace', 'Choose the project folder for this chat']);
  for (var skill of await ins.catalog(root)) rows.push(['@skill ' + skill.name, skill.description]);
  return rows;
}

export async function choose(root, msg, context) {
  var choices = [];
  for (var key of contexts) if (key !== 'skill') choices.push({ label: '@' + key });
  choices.push({ label: '/doctor' }, { label: '/skills', description: 'Manage enabled skills' });
  if (vs.workspace.workspaceFolders?.length) choices.push({ label: '@workspace', description: 'Choose this chat’s project folder' });
  for (var cmd of Object.keys(commands)) choices.push({ label: '/' + cmd });
  for (var kind of ['skills','commands']) {
    for (var item of await ins.catalog(root, kind)) choices.push({ label: (kind === 'skills' ? '@skill ' : '/') + item.name, description: item.description, detail: item.file, kind, name: item.name });
  }
  var selected;
  for (var opt of choices) if (!selected && opt.label === msg.token) selected = opt;
  if (!selected && msg.direct) throw new Error('Unknown command. Use @ / to browse commands.');
  if (!selected) selected = await vs.window.showQuickPick(choices, { placeHolder: 'Attach context or expand a command. Review before sending.' });
  if (!selected) return;
  var name = selected.label.slice(1);
  var value;
  if (name === 'skills') {
    await ins.manage(root);
    return;
  }
  if (name === 'workspace') {
    var folder = await vs.window.showWorkspaceFolderPick({ placeHolder: 'Project folder for this chat' });
    if (!folder) return;
    return { label: '@workspace', workspace: folder.uri.fsPath };
  }
  if (selected.kind) {
    value = await ins.load(root, selected.name, selected.kind, msg.args);
    if (selected.kind === 'commands' && /\$(?:SELECTION|ACTIVE_FILE)\b/.test(value)) {
      var editor = vs.window.activeTextEditor;
      if (!root || !editor || vs.workspace.isTrusted === false) throw new Error('Open a trusted workspace file first.');
      var file = selectedPath(root, editor.document.uri);
      function expand(token) {
        return token === '$SELECTION' ? editor.document.getText(editor.selection) : path.relative(root, file);
      }
      value = value.replace(/\$(?:SELECTION|ACTIVE_FILE)\b/g, expand);
    }
  }
  else if (Object.hasOwn(commands, name)) value = commands[name] + '\n' + (msg.args || '');
  else value = await capture(name, root, msg.conversationId, context);
  if (value === undefined) return;
  var text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (Buffer.byteLength(text) > th.MAX_INSPECT_FILE_BYTES) throw new Error('Context exceeds the inspection limit. Select a smaller range.');
  return { label: selected.label, text, estimatedTokens: te.estimatePromptTokens([{ role: 'user', content: text }]), role: !selected.kind && name === 'review' ? 'review' : !selected.kind && name === 'summarize' ? 'summarization' : undefined };
}
