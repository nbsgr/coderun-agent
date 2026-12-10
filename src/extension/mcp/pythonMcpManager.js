// pythonMcpManager.js — Pure JavaScript Python MCP Server & Environment Manager
// Manages Python MCP discovery, isolated virtualenv (~/.coderun/python-env/),
// unbuffered stdio runtime, and package verification with zero project pollution.

import * as path from 'path';
import * as os from 'os';
import { existsSync, mkdirSync } from 'fs';
import { execFile } from 'child_process';

var PYTHON_ENV_DIR_NAME = 'python-env';
var cachedSystemPython = null;
var cachedUvxResolved = false;
var cachedUvx = null;

function splitCliArgsString(str) {
  var out = [];
  var re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  var m;
  while ((m = re.exec(String(str || ''))) !== null) {
    out.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
  }
  return out;
}

export function getCodeRunPythonEnvDir() {
  return path.join(os.homedir(), '.coderun', PYTHON_ENV_DIR_NAME);
}

export function getVenvPythonPath(venvDir) {
  var base = venvDir || getCodeRunPythonEnvDir();
  if (process.platform === 'win32') {
    return path.join(base, 'Scripts', 'python.exe');
  }
  return path.join(base, 'bin', 'python');
}

export function getVenvPipPath(venvDir) {
  var base = venvDir || getCodeRunPythonEnvDir();
  if (process.platform === 'win32') {
    return path.join(base, 'Scripts', 'pip.exe');
  }
  return path.join(base, 'bin', 'pip');
}

export function isPythonCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return false;
  var lower = cmd.toLowerCase().trim();
  var normalized = lower.replace(/\\/g, '/');
  var base = path.posix.basename(normalized);
  return (
    base === 'python' ||
    base === 'python3' ||
    base === 'py' ||
    base === 'uvx' ||
    base === 'uvx.cmd' ||
    base === 'uvx.exe' ||
    base === 'python.exe' ||
    base === 'python3.exe' ||
    base === 'py.exe' ||
    lower.endsWith('.py')
  );
}

export function findSystemPython() {
  if (cachedSystemPython) {
    return Promise.resolve(cachedSystemPython);
  }

  function executor(resolve) {
    var candidates = process.platform === 'win32'
      ? ['python', 'py', 'python3']
      : ['python3', 'python'];

    function checkCandidate(index) {
      if (index >= candidates.length) {
        resolve(null);
        return;
      }
      var candidate = candidates[index];
      execFile(candidate, ['--version'], { timeout: 5000 }, function onVersionChecked(err, stdout, stderr) {
        if (!err && ((stdout && stdout.toLowerCase().includes('python')) || (stderr && stderr.toLowerCase().includes('python')))) {
          cachedSystemPython = candidate;
          resolve(candidate);
        } else {
          checkCandidate(index + 1);
        }
      });
    }

    checkCandidate(0);
  }

  return new Promise(executor);
}

export function findUvx() {
  if (cachedUvxResolved) {
    return Promise.resolve(cachedUvx);
  }

  function executor(resolve) {
    var uvxCmd = process.platform === 'win32' ? 'uvx.cmd' : 'uvx';
    execFile(uvxCmd, ['--version'], { timeout: 5000 }, function onUvxChecked(err) {
      if (!err) {
        cachedUvxResolved = true;
        cachedUvx = uvxCmd;
        resolve(uvxCmd);
      } else {
        execFile('uvx', ['--version'], { timeout: 5000 }, function onFallbackChecked(err2) {
          cachedUvxResolved = true;
          if (!err2) {
            cachedUvx = 'uvx';
            resolve('uvx');
          } else {
            cachedUvx = null;
            resolve(null);
          }
        });
      }
    });
  }

  return new Promise(executor);
}

export function detectWorkspacePython(workspaceDir) {
  if (!workspaceDir || typeof workspaceDir !== 'string') return null;

  var possibleVenvs = [
    path.join(workspaceDir, '.venv'),
    path.join(workspaceDir, 'venv'),
    path.join(workspaceDir, 'env')
  ];

  for (var i = 0; i < possibleVenvs.length; i++) {
    var venvDir = possibleVenvs[i];
    var venvExe = getVenvPythonPath(venvDir);
    if (existsSync(venvExe)) {
      return venvExe;
    }
  }

  return null;
}

export function ensureCodeRunVenv(systemPython) {
  var venvDir = getCodeRunPythonEnvDir();
  var venvPython = getVenvPythonPath(venvDir);

  if (existsSync(venvPython)) {
    return Promise.resolve(venvPython);
  }

  function executor(resolve, reject) {
    try {
      if (!existsSync(venvDir)) {
        mkdirSync(venvDir, { recursive: true });
      }
    } catch (catchErr) { console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }

    var sysPy = systemPython || cachedSystemPython || 'python';
    console.log('[PYTHON MCP] Creating isolated CodeRun virtualenv at:', venvDir);

    execFile(sysPy, ['-m', 'venv', venvDir], { timeout: 60000 }, function onVenvCreated(err, stdout, stderr) {
      if (err) {
        console.warn('[PYTHON MCP] Failed to create virtualenv with ' + sysPy + ':', err.message);
        resolve(sysPy);
      } else {
        console.log('[PYTHON MCP] Successfully created isolated virtualenv at:', venvDir);
        resolve(venvPython);
      }
    });
  }

  return new Promise(executor);
}

export function isPackageInstalled(pythonExe, packageName) {
  function executor(resolve) {
    if (!packageName) {
      resolve(false);
      return;
    }

    var modName = String(packageName).replace(/-/g, '_');
    var checkScript = 'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec(sys.argv[1]) else 1)';

    execFile(pythonExe, ['-c', checkScript, modName], { timeout: 6000 }, function onImportCheck(err) {
      if (!err) {
        resolve(true);
      } else {
        execFile(pythonExe, ['-m', 'pip', 'show', packageName], { timeout: 6000 }, function onPipShow(err2) {
          resolve(!err2);
        });
      }
    });
  }

  return new Promise(executor);
}

export function installPackage(pythonExe, packageName) {
  function executor(resolve, reject) {
    if (!packageName) {
      reject(new Error('Package name is required'));
      return;
    }

    console.log('[PYTHON MCP] Installing package "' + packageName + '" using:', pythonExe);
    execFile(pythonExe, ['-m', 'pip', 'install', packageName], { timeout: 120000 }, function onInstalled(err, stdout, stderr) {
      if (err) {
        reject(new Error('Failed to install ' + packageName + ': ' + (stderr || err.message)));
      } else {
        console.log('[PYTHON MCP] Successfully installed package:', packageName);
        resolve({ success: true, stdout: stdout, stderr: stderr });
      }
    });
  }

  return new Promise(executor);
}

export function extractPackageName(args) {
  if (!args) return null;
  var list = Array.isArray(args) ? args : String(args).split(' ');
  for (var i = 0; i < list.length; i++) {
    var item = list[i].trim();
    if (item === '-m' && i + 1 < list.length) {
      return list[i + 1].trim();
    }
    if (item.startsWith('mcp-server-') || item.startsWith('mcp_server_')) {
      return item;
    }
  }
  return null;
}

export async function checkPythonPackageInstallation(packageName, workspaceDir) {
  var pipPkg = String(packageName || '').replace(/_/g, '-');
  var wsVenv = detectWorkspacePython(workspaceDir);
  var isolatedVenvExe = getVenvPythonPath(getCodeRunPythonEnvDir());
  var hasIsolatedVenv = existsSync(isolatedVenvExe);
  var sysPy = await findSystemPython();

  if (wsVenv && await isPackageInstalled(wsVenv, packageName)) {
    return {
      installed: true,
      scope: 'workspace',
      pythonExe: wsVenv,
      packageName: packageName,
      pipPackageName: pipPkg,
      workspacePythonExe: wsVenv,
      isolatedPythonExe: hasIsolatedVenv ? isolatedVenvExe : null,
      systemPythonExe: sysPy
    };
  }

  if (hasIsolatedVenv && await isPackageInstalled(isolatedVenvExe, packageName)) {
    return {
      installed: true,
      scope: 'isolated',
      pythonExe: isolatedVenvExe,
      packageName: packageName,
      pipPackageName: pipPkg,
      workspacePythonExe: wsVenv,
      isolatedPythonExe: isolatedVenvExe,
      systemPythonExe: sysPy
    };
  }

  if (sysPy && await isPackageInstalled(sysPy, packageName)) {
    return {
      installed: true,
      scope: 'global',
      pythonExe: sysPy,
      packageName: packageName,
      pipPackageName: pipPkg,
      workspacePythonExe: wsVenv,
      isolatedPythonExe: hasIsolatedVenv ? isolatedVenvExe : null,
      systemPythonExe: sysPy
    };
  }

  return {
    installed: false,
    scope: null,
    pythonExe: null,
    packageName: packageName,
    pipPackageName: pipPkg,
    workspacePythonExe: wsVenv,
    isolatedPythonExe: hasIsolatedVenv ? isolatedVenvExe : null,
    systemPythonExe: sysPy
  };
}

export async function installPythonPackageInScope(packageName, scope, workspaceDir) {
  var normalizedScope = scope === 'global' ? 'global' : (scope === 'workspace' ? 'workspace' : 'isolated');
  var targetPython = null;

  if (normalizedScope === 'workspace') {
    targetPython = detectWorkspacePython(workspaceDir);
    if (!targetPython) {
      throw new Error('No workspace Python virtual environment (.venv/venv/env) found.');
    }
  } else if (normalizedScope === 'global') {
    targetPython = await findSystemPython();
    if (!targetPython) {
      throw new Error('No global system Python installation found on PATH.');
    }
  } else {
    var isolatedExe = getVenvPythonPath(getCodeRunPythonEnvDir());
    if (existsSync(isolatedExe)) {
      targetPython = isolatedExe;
    } else {
      var sysPy = await findSystemPython();
      if (!sysPy) {
        throw new Error('No Python installation found to initialize CodeRun isolated environment.');
      }
      targetPython = await ensureCodeRunVenv(sysPy);
    }
  }

  var installRes = await installPackage(targetPython, packageName);
  return {
    success: true,
    scope: normalizedScope,
    pythonExe: targetPython,
    packageName: packageName,
    stdout: installRes.stdout || '',
    stderr: installRes.stderr || ''
  };
}

export async function preparePythonSpawn(config, workspaceDir) {
  var originalCmd = config.command || 'python';
  var rawArgs = config.args || [];
  var args = Array.isArray(rawArgs) ? rawArgs.slice() : splitCliArgsString(rawArgs);

  var finalCmd = originalCmd;
  if (String(originalCmd).toLowerCase().trim().endsWith('.py')) {
    args.unshift(originalCmd);
    finalCmd = 'python';
  }
  var finalCwd = config.cwd || workspaceDir || undefined;

  // Build unbuffered, UTF-8 Python environment
  var finalEnv = Object.assign({}, process.env, config.env || {});
  finalEnv.PYTHONUNBUFFERED = '1';
  finalEnv.PYTHONIOENCODING = 'utf-8';

  var isWin = process.platform === 'win32';
  var useShell = false;

  // 1. If command is uvx, check uvx availability
  if (originalCmd.toLowerCase() === 'uvx') {
    var uvxPath = await findUvx();
    if (uvxPath) {
      finalCmd = uvxPath;
      if (isWin) useShell = true;
      return {
        command: finalCmd,
        args: args,
        env: finalEnv,
        cwd: finalCwd,
        useShell: useShell
      };
    }
  }

  // 2. Check for workspace virtualenv first (.venv)
  var wsVenv = detectWorkspacePython(workspaceDir);
  if (wsVenv) {
    finalCmd = wsVenv;
  } else {
    // 3. Fallback to isolated CodeRun virtualenv or system Python
    var sysPy = await findSystemPython();
    if (sysPy) {
      var isolatedVenvExe = getVenvPythonPath(getCodeRunPythonEnvDir());
      if (existsSync(isolatedVenvExe)) {
        finalCmd = isolatedVenvExe;
      } else {
        finalCmd = await ensureCodeRunVenv(sysPy);
      }
    }
  }

  // Ensure -u (unbuffered) argument is present if invoking script/module
  var hasUnbufferedFlag = false;
  for (var a = 0; a < args.length; a++) {
    if (args[a] === '-u') {
      hasUnbufferedFlag = true;
      break;
    }
  }
  if (!hasUnbufferedFlag && !args.includes('-c')) {
    args.unshift('-u');
  }

  // If command is a python executable (not uvx) and argument is a package/module name without -m, insert -m
  if (!args.includes('-m') && !args.includes('-c')) {
    for (var aIdx = 0; aIdx < args.length; aIdx++) {
      var tok = args[aIdx];
      if (!tok || tok === '-u' || tok.startsWith('-')) {
        continue;
      }
      if (tok.toLowerCase().endsWith('.py') || tok.includes('/') || tok.includes('\\')) {
        // Explicit script path — never inject -m for this or trailing script args
        break;
      }
      args[aIdx] = tok.replace(/-/g, '_');
      args.splice(aIdx, 0, '-m');
      break;
    }
  }

  // Check if a package is already installed across workspace, isolated, or global Python
  var pkgName = extractPackageName(args);
  if (pkgName && !pkgName.endsWith('.py')) {
    try {
      var pkgStatus = await checkPythonPackageInstallation(pkgName, workspaceDir);
      if (pkgStatus.installed && pkgStatus.pythonExe) {
        finalCmd = pkgStatus.pythonExe;
      } else if (config && config.allowAutoInstall === true) {
        console.log('[PYTHON MCP] Package "' + pkgName + '" not found. Auto-install explicitly enabled.');
        await installPackage(finalCmd, pkgName);
      }
    } catch (installErr) {
      console.warn('[PYTHON MCP] Package check/install fallback:', installErr ? installErr.message : installErr);
    }
  }

  return {
    command: finalCmd,
    args: args,
    env: finalEnv,
    cwd: finalCwd,
    useShell: useShell
  };
}

export function formatPythonMissingModuleTip(stderrText) {
  if (!stderrText || typeof stderrText !== 'string') return '';
  var match = stderrText.match(/No module named ['"]?([^'"\r\n\s]+)['"]?/i);
  if (match && match[1]) {
    var missingMod = match[1];
    var pipPkg = missingMod.replace(/_/g, '-');
    return '\n\n💡 CodeRun Tip: Python module "' + missingMod + '" is not installed in your Python environment.\n' +
      '• To install it, run: pip install ' + pipPkg + '\n' +
      '• Or if running a local script, specify the file path: -u server.py (or path/to/script.py)\n' +
      '• If you have uv installed, you can also run it via: uvx ' + pipPkg;
  }
  return '';
}

// Resolve a bare console-script command inside workspace .venv or ~/.coderun/python-env
export function resolvePythonVenvExecutable(command, workspaceDir) {
  if (!command || typeof command !== 'string') return null;
  var trimmed = command.trim();
  if (!trimmed || trimmed.indexOf('/') !== -1 || trimmed.indexOf('\\') !== -1) {
    return null;
  }

  var binFolder = process.platform === 'win32' ? 'Scripts' : 'bin';
  var candidateNames = process.platform === 'win32'
    ? (trimmed.toLowerCase().endsWith('.exe') ? [trimmed] : [trimmed + '.exe', trimmed + '.cmd', trimmed])
    : [trimmed];

  var envDirs = [];
  if (workspaceDir && typeof workspaceDir === 'string') {
    envDirs.push(path.join(workspaceDir, '.venv'));
    envDirs.push(path.join(workspaceDir, 'venv'));
    envDirs.push(path.join(workspaceDir, 'env'));
  }
  envDirs.push(getCodeRunPythonEnvDir());

  for (var di = 0; di < envDirs.length; di++) {
    for (var ci = 0; ci < candidateNames.length; ci++) {
      var fullPath = path.join(envDirs[di], binFolder, candidateNames[ci]);
      if (existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
}

// Inspect console_scripts and top-level modules of an installed Python package
export function inspectPythonPackageEntrypoints(pythonExe, packageName) {
  function executor(resolve) {
    if (!pythonExe || !packageName) {
      resolve({ consoleScripts: [], modules: [] });
      return;
    }

    var pyScript = [
      'import importlib.metadata as m, json, sys',
      'name = sys.argv[1]',
      'dist = None',
      'for cand in (name, name.replace("_", "-"), name.replace("-", "_")):',
      '    try:',
      '        dist = m.distribution(cand)',
      '        break',
      '    except Exception:',
      '        pass',
      'scripts = []',
      'mods = []',
      'if dist:',
      '    for ep in dist.entry_points:',
      '        if ep.group == "console_scripts":',
      '            scripts.append(ep.name)',
      '    tl = dist.read_text("top_level.txt")',
      '    if tl:',
      '        mods = [line.strip() for line in tl.splitlines() if line.strip()]',
      'print(json.dumps({"consoleScripts": scripts, "modules": mods}))'
    ].join('\n');

    execFile(pythonExe, ['-c', pyScript, packageName], { timeout: 6000 }, function onMetaDone(err, stdout) {
      if (err || !stdout) {
        resolve({ consoleScripts: [], modules: [] });
        return;
      }
      try {
        var parsed = JSON.parse(String(stdout).trim());
        resolve({
          consoleScripts: Array.isArray(parsed.consoleScripts) ? parsed.consoleScripts : [],
          modules: Array.isArray(parsed.modules) ? parsed.modules : []
        });
      } catch (parseErr) {
        console.debug('[PYTHON MCP] Metadata parse fallback:', parseErr ? parseErr.message : parseErr);
        resolve({ consoleScripts: [], modules: [] });
      }
    });
  }

  return new Promise(executor);
}

export function getPythonTemplateConfig() {
  return {
    id: 'python',
    name: 'python-server',
    command: 'python',
    args: '-u server.py',
    transport: 'stdio',
    description: 'Local Python MCP Server (runs in isolated CodeRun environment)',
    placeholder: 'e.g. -u server.py or -u -m mcp_server_sqlite'
  };
}
