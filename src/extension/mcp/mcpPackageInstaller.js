// ==========================================
// MCP PACKAGE CHECKER & SCOPED INSTALLER
// ==========================================

import * as path from 'path';
import * as os from 'os';
import { existsSync, mkdirSync } from 'fs';
import { execFile } from 'child_process';
import * as pm from './pythonMcpManager.js';
import * as mc from './mcpClient.js';

var SAFE_PACKAGE_SPEC_REGEX = /^[a-zA-Z0-9@._/\-[\]=<>!~+]+$/;
var REGISTRY_TIMEOUT_MS = 3500;
var cachedNpmGlobalRoot = null;

// Return the CodeRun isolated npm prefix directory (~/.coderun/npm-env)
export function getCodeRunNpmEnvDir() {
  return path.join(os.homedir(), '.coderun', 'npm-env');
}

// Validate a package specifier against shell metacharacters and whitespace
export function isValidPackageSpec(pkgName) {
  if (!pkgName || typeof pkgName !== 'string') return false;
  var trimmed = pkgName.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed.indexOf('..') !== -1) return false;
  return SAFE_PACKAGE_SPEC_REGEX.test(trimmed);
}

// Extract the base npm package name from a specifier (preserving @scope/pkg, stripping @version)
function stripNpmVersionTag(pkgSpec) {
  var s = String(pkgSpec || '').trim();
  if (!s) return '';
  if (s.startsWith('@')) {
    var slashIdx = s.indexOf('/');
    if (slashIdx === -1) return s;
    var atIdx = s.indexOf('@', slashIdx + 1);
    return atIdx !== -1 ? s.slice(0, atIdx) : s;
  }
  var plainAt = s.indexOf('@');
  return plainAt !== -1 ? s.slice(0, plainAt) : s;
}

// Extract the npm package name from npx arguments (ignoring leading flags like -y / --yes)
export function extractNpxPackageName(args) {
  if (!args) return null;
  var list = Array.isArray(args) ? args : String(args).split(/\s+/);
  for (var i = 0; i < list.length; i++) {
    var tok = String(list[i] || '').trim();
    if (!tok) continue;
    if (tok === '-p' || tok === '--package') {
      if (i + 1 < list.length) {
        return stripNpmVersionTag(list[i + 1]);
      }
      return null;
    }
    if (tok.startsWith('-')) continue;
    return stripNpmVersionTag(tok);
  }
  return null;
}

// Fetch JSON metadata from PyPI or npm registry with a short timeout
async function fetchRegistryJson(url) {
  var ctrl = new AbortController();
  var timer = setTimeout(function onRegTimeout() {
    ctrl.abort();
  }, REGISTRY_TIMEOUT_MS);

  try {
    var res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal
    });
    if (res.status === 404) {
      return { ok: false, status: 404, data: null };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    var data = await res.json();
    return { ok: true, status: res.status, data: data };
  } catch (regErr) {
    return { ok: false, status: 0, error: regErr ? regErr.message : String(regErr) };
  } finally {
    clearTimeout(timer);
  }
}

// Verify whether a package name is published on PyPI or npm registry
export async function checkRegistryAvailability(ecosystem, packageName) {
  var clean = String(packageName || '').trim();
  if (!clean) {
    return { checked: false, published: null };
  }

  if (ecosystem === 'npm') {
    var baseNpm = stripNpmVersionTag(clean);
    var npmRes = await fetchRegistryJson('https://registry.npmjs.org/' + encodeURIComponent(baseNpm).replace('%40', '@'));
    if (npmRes.ok && npmRes.data) {
      return {
        checked: true,
        published: true,
        registryName: npmRes.data.name || baseNpm,
        summary: npmRes.data.description || ''
      };
    }
    if (npmRes.status === 404) {
      return { checked: true, published: false };
    }
    return { checked: false, published: null, reason: npmRes.error || ('HTTP ' + npmRes.status) };
  }

  var pipCandidate = clean.replace(/_/g, '-');
  var candidates = [pipCandidate];
  if (clean !== pipCandidate) {
    candidates.push(clean);
  }

  var lastStatus = 0;
  var lastErr = '';
  for (var i = 0; i < candidates.length; i++) {
    var cand = candidates[i];
    var pyRes = await fetchRegistryJson('https://pypi.org/pypi/' + encodeURIComponent(cand) + '/json');
    if (pyRes.ok && pyRes.data && pyRes.data.info) {
      return {
        checked: true,
        published: true,
        registryName: pyRes.data.info.name || cand,
        version: pyRes.data.info.version || '',
        summary: pyRes.data.info.summary || ''
      };
    }
    lastStatus = pyRes.status;
    if (pyRes.error) lastErr = pyRes.error;
  }

  if (lastStatus === 404) {
    return { checked: true, published: false };
  }
  return { checked: false, published: null, reason: lastErr || ('HTTP ' + lastStatus) };
}

// Resolve global node_modules directory via npm root -g
function findGlobalNpmRoot() {
  if (cachedNpmGlobalRoot) {
    return Promise.resolve(cachedNpmGlobalRoot);
  }

  function executor(resolve) {
    var spec = mc.resolveStdioSpawnSpec('npm', ['root', '-g'], process.env, undefined, process.platform === 'win32');
    execFile(spec.command, spec.args, Object.assign({ timeout: 8000 }, spec.options), function onNpmRootDone(err, stdout) {
      if (!err && stdout) {
        var rootPath = String(stdout).trim();
        if (rootPath) {
          cachedNpmGlobalRoot = rootPath;
          resolve(rootPath);
          return;
        }
      }
      resolve(null);
    });
  }

  return new Promise(executor);
}

// Resolve a bare npm binary inside workspace node_modules/.bin or ~/.coderun/npm-env/node_modules/.bin
export function resolveIsolatedNpmExecutable(command, workspaceDir) {
  if (!command || typeof command !== 'string') return null;
  var trimmed = command.trim();
  if (!trimmed || trimmed.indexOf('/') !== -1 || trimmed.indexOf('\\') !== -1) {
    return null;
  }

  var candidateNames = process.platform === 'win32'
    ? (trimmed.toLowerCase().endsWith('.cmd') ? [trimmed] : [trimmed + '.cmd', trimmed + '.exe', trimmed])
    : [trimmed];

  var binDirs = [];
  if (workspaceDir && typeof workspaceDir === 'string') {
    binDirs.push(path.join(workspaceDir, 'node_modules', '.bin'));
  }
  binDirs.push(path.join(getCodeRunNpmEnvDir(), 'node_modules', '.bin'));

  for (var di = 0; di < binDirs.length; di++) {
    for (var ci = 0; ci < candidateNames.length; ci++) {
      var fullPath = path.join(binDirs[di], candidateNames[ci]);
      if (existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
}

// Check whether an npm package is installed in workspace, isolated ~/.coderun/npm-env, or global node_modules
export async function checkNpmPackageInstallation(packageName, workspaceDir) {
  var baseName = stripNpmVersionTag(packageName);
  if (!baseName) {
    return { installed: false, scope: null, packageName: packageName };
  }

  var pkgParts = baseName.split('/');
  if (workspaceDir && typeof workspaceDir === 'string') {
    var wsPkgDir = path.join.apply(path, [workspaceDir, 'node_modules'].concat(pkgParts));
    if (existsSync(wsPkgDir)) {
      return { installed: true, scope: 'workspace', packageName: baseName, installPath: wsPkgDir };
    }
  }

  var isolatedRoot = path.join(getCodeRunNpmEnvDir(), 'node_modules');
  var isolatedPkgDir = path.join.apply(path, [isolatedRoot].concat(pkgParts));
  if (existsSync(isolatedPkgDir)) {
    return { installed: true, scope: 'isolated', packageName: baseName, installPath: isolatedPkgDir };
  }

  var globalRoot = await findGlobalNpmRoot();
  if (globalRoot) {
    var globalPkgDir = path.join.apply(path, [globalRoot].concat(pkgParts));
    if (existsSync(globalPkgDir)) {
      return { installed: true, scope: 'global', packageName: baseName, installPath: globalPkgDir };
    }
  }

  return { installed: false, scope: null, packageName: baseName };
}

// Inspect a stdio command + args to determine whether an installable Python/npm package is missing
export async function checkMcpPackageStatus(command, args, workspaceDir, options) {
  var opts = options || {};
  var cmd = String(command || '').trim();
  if (!cmd) {
    return { checkable: false, installed: true };
  }

  var lowerBase = path.posix.basename(cmd.toLowerCase().replace(/\\/g, '/'));

  if (pm.isPythonCommand(cmd)) {
    if (lowerBase === 'uvx' || lowerBase === 'uvx.cmd' || lowerBase === 'uvx.exe') {
      var uvxPkg = extractNpxPackageName(args);
      var uvxReg = (opts.checkRegistry && uvxPkg)
        ? await checkRegistryAvailability('python', uvxPkg)
        : { checked: false, published: null };
      return {
        checkable: false,
        installed: true,
        ecosystem: 'python',
        runner: 'uvx',
        packageName: uvxPkg,
        publishedOnRegistry: uvxReg.published,
        registryChecked: uvxReg.checked,
        registryName: uvxReg.registryName || null,
        registrySummary: uvxReg.summary || ''
      };
    }

    var pkgName = pm.extractPackageName(args);
    if (!pkgName || pkgName.endsWith('.py')) {
      return { checkable: false, installed: true, ecosystem: 'python' };
    }

    var pyStatus = await pm.checkPythonPackageInstallation(pkgName, workspaceDir);
    if (pyStatus.installed) {
      var meta = await pm.inspectPythonPackageEntrypoints(pyStatus.pythonExe, pkgName);
      return {
        checkable: true,
        ecosystem: 'python',
        installed: true,
        scope: pyStatus.scope,
        packageName: pyStatus.packageName,
        pipPackageName: pyStatus.pipPackageName,
        pythonExe: pyStatus.pythonExe,
        consoleScripts: meta.consoleScripts,
        modules: meta.modules
      };
    }

    var pyReg = opts.checkRegistry
      ? await checkRegistryAvailability('python', pyStatus.pipPackageName)
      : { checked: false, published: null };

    return {
      checkable: true,
      ecosystem: 'python',
      installed: false,
      scope: null,
      packageName: pyStatus.packageName,
      pipPackageName: pyStatus.pipPackageName,
      pythonExe: null,
      publishedOnRegistry: pyReg.published,
      registryChecked: pyReg.checked,
      registryName: pyReg.registryName || null,
      registrySummary: pyReg.summary || ''
    };
  }

  if (lowerBase === 'npx' || lowerBase === 'npx.cmd' || lowerBase === 'npx.exe') {
    var npmPkg = extractNpxPackageName(args);
    if (!npmPkg) {
      return { checkable: false, installed: true, ecosystem: 'npm', runner: 'npx' };
    }
    var npmStatus = await checkNpmPackageInstallation(npmPkg, workspaceDir);
    var npmReg = (!npmStatus.installed && opts.checkRegistry)
      ? await checkRegistryAvailability('npm', npmPkg)
      : { checked: false, published: null };

    return {
      checkable: false,
      npmCheckable: true,
      ecosystem: 'npm',
      runner: 'npx',
      installed: npmStatus.installed,
      scope: npmStatus.scope,
      packageName: npmStatus.packageName,
      publishedOnRegistry: npmReg.published,
      registryChecked: npmReg.checked,
      registryName: npmReg.registryName || null,
      registrySummary: npmReg.summary || ''
    };
  }

  return { checkable: false, installed: true };
}

// Install a Python or npm MCP package into the requested scope (global or isolated) only if missing
export async function installMcpPackageInScope(options) {
  var opts = options || {};
  var pkgName = typeof opts.packageName === 'string' ? opts.packageName.trim() : '';
  var ecosystem = opts.ecosystem === 'npm' ? 'npm' : 'python';
  var scope = opts.scope === 'global' ? 'global' : (opts.scope === 'workspace' ? 'workspace' : 'isolated');
  var workspaceDir = opts.workspaceDir || '';

  if (!isValidPackageSpec(pkgName)) {
    throw new Error('Invalid package name "' + pkgName + '". Only standard package characters are allowed.');
  }

  if (ecosystem === 'python') {
    var pyStatus = await pm.checkPythonPackageInstallation(pkgName, workspaceDir);
    if (pyStatus.installed) {
      var existingMeta = await pm.inspectPythonPackageEntrypoints(pyStatus.pythonExe, pkgName);
      return {
        success: true,
        alreadyInstalled: true,
        installed: false,
        ecosystem: 'python',
        scope: pyStatus.scope,
        packageName: pyStatus.packageName,
        pipPackageName: pyStatus.pipPackageName,
        pythonExe: pyStatus.pythonExe,
        consoleScripts: existingMeta.consoleScripts,
        modules: existingMeta.modules
      };
    }

    var pyRegCheck = await checkRegistryAvailability('python', pkgName);
    if (pyRegCheck.checked && pyRegCheck.published === false) {
      throw new Error('Python package "' + pkgName + '" was not found on PyPI (404). Verify the exact package name before installing.');
    }

    var pyInstall = await pm.installPythonPackageInScope(pkgName, scope, workspaceDir);
    var installedMeta = await pm.inspectPythonPackageEntrypoints(pyInstall.pythonExe, pkgName);
    return {
      success: true,
      alreadyInstalled: false,
      installed: true,
      ecosystem: 'python',
      scope: pyInstall.scope,
      packageName: pkgName,
      pipPackageName: pkgName.replace(/_/g, '-'),
      pythonExe: pyInstall.pythonExe,
      consoleScripts: installedMeta.consoleScripts,
      modules: installedMeta.modules,
      stdout: pyInstall.stdout,
      stderr: pyInstall.stderr
    };
  }

  var npmStatus = await checkNpmPackageInstallation(pkgName, workspaceDir);
  if (npmStatus.installed) {
    return {
      success: true,
      alreadyInstalled: true,
      installed: false,
      ecosystem: 'npm',
      scope: npmStatus.scope,
      packageName: npmStatus.packageName,
      installPath: npmStatus.installPath
    };
  }

  var npmRegCheck = await checkRegistryAvailability('npm', pkgName);
  if (npmRegCheck.checked && npmRegCheck.published === false) {
    throw new Error('npm package "' + pkgName + '" was not found on the npm registry (404). Verify the exact package name before installing.');
  }

  var npmArgs;
  var npmCwd;
  if (scope === 'global') {
    npmArgs = ['install', '-g', pkgName];
  } else if (scope === 'workspace') {
    if (!workspaceDir) {
      throw new Error('Workspace directory is required for workspace npm installation.');
    }
    npmArgs = ['install', pkgName];
    npmCwd = workspaceDir;
  } else {
    var isolatedDir = getCodeRunNpmEnvDir();
    if (!existsSync(isolatedDir)) {
      mkdirSync(isolatedDir, { recursive: true });
    }
    npmArgs = ['install', '--prefix', isolatedDir, pkgName];
  }

  function runNpmInstall(resolve, reject) {
    var spec = mc.resolveStdioSpawnSpec('npm', npmArgs, process.env, npmCwd, process.platform === 'win32');
    execFile(spec.command, spec.args, Object.assign({ timeout: 120000 }, spec.options), function onNpmDone(err, stdout, stderr) {
      if (err) {
        reject(new Error('Failed to install npm package "' + pkgName + '": ' + (stderr || err.message)));
        return;
      }
      resolve({
        success: true,
        alreadyInstalled: false,
        installed: true,
        ecosystem: 'npm',
        scope: scope,
        packageName: pkgName,
        stdout: stdout || '',
        stderr: stderr || ''
      });
    });
  }

  return new Promise(runNpmInstall);
}
