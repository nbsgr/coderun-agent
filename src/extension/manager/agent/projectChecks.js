// ==========================================
// DISCOVER CHECK NAMES WITHOUT RUNNING PROJECT SCRIPTS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pt from 'node:path';
import * as vc from './classifyVerificationCommand.js';

export async function managerFor(workspace, declaration) {
  var declared = /^(npm|pnpm|yarn|bun)@/.exec(declaration || '')?.[1];
  if (declared) return declared;
  var detected = new Set();
  var markers = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun' };
  for (var name of Object.keys(markers)) {
    try {
      if ((await fs.lstat(pt.join(workspace, name))).isFile()) detected.add(markers[name]);
    } catch (error) {
      if (error.code !== 'ENOENT') return '';
    }
  }
  if (detected.size > 1) return '';
  return detected.values().next().value || 'npm';
}

export async function discover(workspace) {
  if (typeof workspace !== 'string' || !workspace) return [];
  var commands = [];
  var projects = [
    ['Cargo.toml', 'cargo test'], ['go.mod', 'go test ./...'], ['pytest.ini', 'python -m pytest'],
    ['pom.xml', 'mvn test'], ['build.gradle', 'gradle test'], ['build.gradle.kts', 'gradle test']
  ];
  for (var [marker, check] of projects) {
    try {
      var entry = await fs.lstat(pt.join(workspace, marker));
      if (entry.isFile() && !commands.includes(check)) commands.push(check);
    } catch {
      // Optional marker is absent or inaccessible.
    }
  }
  try {
    var manifest = pt.join(workspace, 'package.json');
    var info = await fs.lstat(manifest);
    if (!info.isFile() || info.size > 512 * 1024) return commands;
    var project = JSON.parse(await fs.readFile(manifest, 'utf8'));
    var manager = await managerFor(workspace, project.packageManager);
    if (!manager) return commands;
    for (var name of Object.keys(project.scripts || {})) {
      if (!/^(test|lint|typecheck|type-check|build|check|verify)(:[a-z0-9_-]+)?$/i.test(name)) continue;
      if (/:watch$/i.test(name) || /no test specified/i.test(project.scripts[name])) continue;
      var command = manager + ' run ' + name;
      if (vc.classify('run_terminal', command)) commands.push(command);
      // The manifest byte limit bounds discovery. Do not hide later check scripts.
    }
  } catch {
    // Other project types can still provide checks through explicit instructions.
  }
  return commands;
}
