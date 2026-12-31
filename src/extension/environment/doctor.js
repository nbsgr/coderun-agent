import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as th from '../tools/shared/toolHelpers.js';
import * as capacity from '../manager/subagents/providerCapacity.js';
import * as server from '../manager/terminal/applicationServer.js';
import * as browser from '../manager/browser/browserInstaller.js';
import semver from 'semver';
import * as checks from '../manager/agent/projectChecks.js';

export function hardware() {
  var free = os.freemem();
  var total = os.totalmem();
  return { host: os.platform(), architecture: os.arch(), processors: os.availableParallelism(),
    freeBytes: free, totalBytes: total, modelServer: 'Unknown until inspected',
    guidance: 'Extension host resources only. Remote inference and shared GPU memory may differ.' };
}

export async function runtimeResources(endpoint) {
  var result = hardware();
  if (!endpoint) return result;
  var url = new URL(endpoint);
  if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password) return result;
  try {
    var response = await fetch(new URL('/api/ps', url), { redirect: 'error', signal: AbortSignal.timeout(2500) });
    if (!response.ok) return result;
    var models = (await response.json()).models;
    capacity.observe({ baseUrl: endpoint }, models);
    result.loaded = [];
    for (var m of models || []) {
      result.loaded.push({ name: m.name, bytes: m.size, gpuBytes: m.size_vram, context: m.context_length });
      var resident = m.size - m.size_vram;
      if (resident > result.freeBytes) {
        result.recommendation = { preset: 'economy', providerConcurrency: 1, reuseModel: m.name, contextCeiling: m.context_length };
        result.guidance = 'Another instance would need at least ' + resident + ' host bytes. Only ' + result.freeBytes + ' are free. Reuse the loaded model and avoid expanding its context.';
      }
    }
    result.modelServer = url.host;
  } catch (error) { result.runtimeStatus = error.message; }
  return result;
}

async function present(file) {
  try { await fs.access(file); return true; }
  catch { return false; }
}

async function executable(name) {
  var extensions = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (var dir of (process.env.PATH || '').split(pt.delimiter)) {
    if (!pt.isAbsolute(dir)) continue;
    for (var ext of extensions) {
      try {
        var file = pt.join(dir, name + ext);
        await fs.access(file, fs.constants.X_OK);
        if ((await fs.stat(file)).isFile()) return 'available on host PATH';
      } catch { continue; }
    }
  }
  return 'not found on host PATH';
}

export function observe(session, result) {
  if (!session || result?.success !== true) return;
  var runtime = result.exit_code === 0 && /^(node|npm|yarn|pnpm|bun)\s+(?:--version|-v)$/.exec(result.command?.trim() || '')?.[1];
  if (runtime) {
    var version = typeof result.stdout === 'string' && semver.valid(result.stdout.trim());
    if (version) {
      session.runtimeVersions ||= {};
      session.runtimeVersions[runtime] = version;
    }
  }
  if (result.serverReadiness?.status === 'ready') {
    var command = result.command?.trim() || '';
    var safe = /^(?:npm|yarn|pnpm|bun) (?:run )?[\w:.-]+$/.test(command);
    session.launch = { url: result.serverReadiness.url, command: safe ? command : undefined, httpStatus: result.serverReadiness.httpStatus };
  }
}

async function configuration(root, file) {
  var keys = new Set();
  if (!await present(pt.join(root, file))) return keys;
  var data = await th.readBoundedUtf8File(th.resolveToolPath(root, file), th.MAX_INSPECT_FILE_BYTES, 'doctor');
  for (var match of data.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z_0-9]*)[ \t]*=/gm)) keys.add(match[1]);
  return keys;
}

var recent;
async function manifestAt(root) {
  var file = th.resolveToolPath(root, 'package.json');
  var stat = await fs.stat(file, { bigint: true });
  var key = [file, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join('|');
  if (recent?.key !== key) {
    var manifest = JSON.parse(await th.readBoundedUtf8File(file, th.MAX_INSPECT_FILE_BYTES, 'doctor'));
    recent = { key, manifest };
  }
  return recent.manifest;
}

export async function inspect(root, context = {}, readyUrl) {
  var results = { manifests: [], runtimes: {}, checks: await checks.discover(root) };
  results.chromiumInstalled = Boolean(browser.detectSystemBrowser());
  var config = context.config;
  if (config) results.provider = { name: config.provider, model: config.model, configured: Boolean(config.model && (!config.needsKey || config.apiKey)), connectivity: 'not probed' };
  if (readyUrl) {
    try { await server.checkPort(readyUrl, context); results.port = 'available'; }
    catch (error) { results.port = error.message; }
  }
  var markers = { 'package.json':'node', 'yarn.lock':'yarn', 'pnpm-lock.yaml':'pnpm', 'bun.lock':'bun',
    'package-lock.json':'npm', 'requirements.txt':'python', 'pyproject.toml':'python', 'Cargo.toml':'cargo',
    'go.mod':'go', 'pom.xml':'mvn', 'build.gradle':'gradle', 'build.gradle.kts':'gradle' };
  var tools = new Set(['git']);
  for (var marker of Object.keys(markers)) {
    if (!await present(pt.join(root, marker))) continue;
    tools.add(markers[marker]);
    results.manifests.push(marker);
  }
  for (var tool of tools) results.runtimes[tool] = await executable(tool);
  if (tools.has('node')) {
    try {
      var manifest = await manifestAt(root);
      results.packageManager = await checks.managerFor(root, manifest.packageManager) || 'conflicting lockfiles';
      results.versionChecks = {};
      for (var runtime of ['node','npm','pnpm','yarn','bun']) {
        var requirement = manifest.engines?.[runtime];
        if (typeof requirement !== 'string') continue;
        var observed = context.instructionSession?.runtimeVersions?.[runtime];
        results.versionChecks[runtime] = !observed ? 'unverified, run ' + runtime + ' --version with normal terminal permissions and inspect again' :
          { observed, satisfies: semver.validRange(requirement) ? semver.satisfies(observed, requirement) : null };
      }
      results.engines = manifest.engines;
      results.workspaces = Boolean(manifest.workspaces);
      results.missingLocalModules = [];
      for (var name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
        if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) continue;
        if (!await present(pt.join(root, 'node_modules', name, 'package.json'))) results.missingLocalModules.push(name);
      }
      results.localModules = await present(pt.join(root, 'node_modules')) ? 'directory present, local paths only. Hoisted dependencies and alternative linkers may resolve elsewhere' : 'unknown (check workspace or alternative linker)';
    } catch (error) { results.manifestError = error.message; }
  }
  results.environmentTemplate = await present(pt.join(root, '.env.example'));
  results.environmentFile = await present(pt.join(root, '.env'));
  if (results.environmentTemplate) {
    try {
      var expected = await configuration(root, '.env.example');
      var supplied = await configuration(root, '.env');
      results.absentFromLocalEnv = [];
      for (var key of expected) if (!supplied.has(key)) results.absentFromLocalEnv.push(key);
    } catch { results.configuration = 'Unable to compare local configuration names'; }
  }
  return results;
}

export async function* doctor(args, context) {
  var root = th.extractWorkspace(context);
  var target = args.folder_path ? th.resolveToolPath(root, args.folder_path) : root;
  yield { type: 'tool_result', tool: 'inspect_environment', success: true, content: JSON.stringify(await inspect(target, context, args.readyUrl)) };
}
