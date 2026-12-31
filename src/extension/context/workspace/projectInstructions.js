import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import * as vs from 'vscode';
import * as th from '../../tools/shared/toolHelpers.js';

function inside(root, file) {
  var rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

async function read(root, file, metadataOnly) {
  try {
    if (!inside(root, file) || !inside(await fs.realpath(root), await fs.realpath(file))) return '';
    if (!(await fs.lstat(file)).isFile()) return '';
    if (!metadataOnly) return await th.readBoundedUtf8File(file, th.MAX_INSPECT_FILE_BYTES, 'instructions');
    var handle = await fs.open(file, 'r');
    try {
      var buffer = Buffer.alloc(4096); // Catalog preview only. Full instructions load on demand.
      var chunk = await handle.read(buffer);
      return buffer.toString('utf8', 0, chunk.bytesRead);
    } finally { await handle.close(); }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return '';
    throw error;
  }
}

export async function scoped(root, target) {
  if (!root || vs.workspace?.isTrusted === false) return '';
  root = path.resolve(root);
  var folder = target ? path.dirname(path.resolve(root, target)) : root;
  if (!inside(root, folder)) return '';
  var parts = [];
  while (!target || folder !== root) {
    var file = path.join(folder, 'AGENTS.md');
    var rules = await read(root, file);
    if (rules.trim()) parts.unshift('Project guidance for ' + path.relative(root, file) + '\n' + rules);
    if (!target || folder === path.dirname(folder)) break;
    folder = path.dirname(folder);
  }
  return parts.join('\n\n');
}

export async function beforeChange(root, target, session) {
  if (!session || !target || !root) return '';
  var rules = await scoped(path.resolve(root), target);
  if (!rules) return '';
  session.directoryRules ||= new Set();
  if (session.directoryRules.has(rules)) return '';
  session.directoryRules.add(rules);
  return 'No change made. Review the following directory guidance before retrying. More specific guidance applies within its scope. User instructions and permissions take precedence.\n' + rules;
}

async function entries(folder) {
  try { return await fs.readdir(folder, { withFileTypes: true }); }
  catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') console.warn('[SKILLS] Discovery failed', error.code);
    return [];
  }
}

export async function catalog(root, kind = 'skills', includeDisabled = false) {
  var result = [];
  var disabled = new Set(vs.workspace?.getConfiguration?.('coderun')?.get?.('disabledSkills', []) || []);
  var seen = new Set();
  var bases = [];
  if (root && vs.workspace?.isTrusted !== false) bases.push(path.resolve(root));
  bases.push(os.homedir());
  for (var base of bases) {
    for (var parent of kind === 'skills' ? ['.coderun', '.agents'] : ['.coderun']) {
      var dir = path.join(base, parent, kind);
      for (var entry of await entries(dir)) {
        var skill = kind === 'skills';
        if (skill ? !entry.isDirectory() : !entry.isFile() || !entry.name.endsWith('.md')) continue;
        var file = skill ? path.join(dir, entry.name, 'SKILL.md') : path.join(dir, entry.name);
        try {
          var head = await read(base, file, true);
          if (!head.trim()) continue;
          var meta = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(head)?.[1] || '';
          if (/^---\r?\n/.test(head) && !meta) continue;
          var name = /^name:\s*['"]?([\w.-]+)/m.exec(meta)?.[1] || (skill ? entry.name : entry.name.slice(0, -3));
          if (!/^[\w.-]+$/.test(name)) continue;
          if (seen.has(name) || skill && !includeDisabled && disabled.has(name)) continue;
          seen.add(name);
          result.push({ name, description: /^description:[ \t]*(.+)$/m.exec(meta)?.[1] || name, file, base });
        } catch (error) { console.warn('[SKILLS] Cannot inspect entry', error.message); }
      }
    }
  }
  return result;
}

export async function manage(root) {
  var settings = vs.workspace.getConfiguration('coderun');
  var disabled = new Set(settings.get('disabledSkills', []));
  var options = [];
  for (var entry of await catalog(root, 'skills', true)) {
    options.push({ label: entry.name, description: entry.description, detail: entry.file, picked: !disabled.has(entry.name) });
  }
  if (!options.length) return vs.window.showInformationMessage('No local skills discovered.');
  var selected = await vs.window.showQuickPick(options, { canPickMany: true, title: 'Enable skills by name across trusted workspaces' });
  if (!selected) return;
  for (var option of options) disabled.add(option.label);
  for (var item of selected) disabled.delete(item.label);
  await settings.update('disabledSkills', Array.from(disabled), vs.ConfigurationTarget.Global);
}

export async function load(root, name, kind, args) {
  for (var item of await catalog(root, kind)) {
    if (item.name !== name) continue;
    var body = await read(item.base, item.file);
    if (!body) break;
    var content = body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
    if (args && !content.includes('$ARGUMENTS')) content += '\n' + args;
    function substitute() { return args || ''; }
    if (kind === 'skills') return 'Skill ' + name + ' (' + path.relative(item.base, item.file) + '). Resolve resources relative to this file using normal permissions.\n' + content;
    return content.replaceAll('$ARGUMENTS', substitute);
  }
  throw new Error('Unknown or unavailable instruction ' + name);
}

export async function sources(root, target) {
  if (!root || vs.workspace?.isTrusted === false) return [];
  var result = [];
  var base = path.resolve(root);
  var folder = target && inside(base, target) ? path.dirname(target) : base;
  while (inside(base, folder)) {
    var file = path.join(folder, 'AGENTS.md');
    if (await read(base, file, true)) result.unshift(path.relative(base, file));
    if (folder === base || path.dirname(folder) === folder) break;
    folder = path.dirname(folder);
  }
  return result;
}

export async function describe(root) {
  var sections = [];
  try { sections.push(await scoped(root)); }
  catch (error) { sections.push('AGENTS.md unavailable. Inspect before editing. ' + error.message); }
  for (var item of await catalog(root)) sections.push('Available via load_skill: ' + item.name + ' — ' + item.description);
  return sections.filter(Boolean).join('\n');
}

export async function* loadSkill(args, context) {
  var content = await load(th.extractWorkspace(context), args.name, 'skills');
  yield { type: 'tool_result', tool: 'load_skill', success: true, content };
}
