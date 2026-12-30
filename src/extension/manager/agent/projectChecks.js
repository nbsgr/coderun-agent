// ==========================================
// DISCOVER CHECK NAMES WITHOUT RUNNING PROJECT SCRIPTS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pt from 'node:path';
import * as vc from './classifyVerificationCommand.js';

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
    var manager = /^(pnpm|yarn|bun)@/.exec(project.packageManager || '')?.[1] || 'npm';
    for (var name of Object.keys(project.scripts || {})) {
      if (!/^(test|lint|typecheck|type-check|build|check|verify)(:[a-z0-9_-]+)?$/i.test(name)) continue;
      if (/:watch$/i.test(name) || /no test specified/i.test(project.scripts[name])) continue;
      var command = manager + ' run ' + name;
      if (vc.classify('run_terminal', command)) commands.push(command);
      if (commands.length >= 10) break;
    }
  } catch {
    // Other project types can still provide checks through explicit instructions.
  }
  return commands;
}
