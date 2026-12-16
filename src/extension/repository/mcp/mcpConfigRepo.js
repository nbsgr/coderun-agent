// ==========================================
// MCP SERVER CONFIG FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync, mkdirSync } from 'fs';
import * as path from 'path';
import * as os from 'os';

var _mcpConfigDirOverride = '';
var _mcpWriteCounter = 0;
var _lastMcpConfigError = '';
var _mcpRetryDelaysMs = [40, 120, 280];

function waitMcpRetryMs(ms) {
  return new Promise(function resolveMcpWait(resolve) {
    setTimeout(resolve, ms);
  });
}

// Resolve active MCP config directory cleanly (explicit override -> env -> ~/.coderun)
function resolveMcpConfigDir() {
  if (_mcpConfigDirOverride) {
    return _mcpConfigDirOverride;
  }
  if (typeof process.env.CODERUN_MCP_CONFIG_DIR === 'string' && process.env.CODERUN_MCP_CONFIG_DIR.trim()) {
    return process.env.CODERUN_MCP_CONFIG_DIR.trim();
  }
  return path.join(os.homedir(), '.coderun');
}

function resolveMcpConfigFile() {
  return path.join(resolveMcpConfigDir(), 'mcp_servers.json');
}

// Allow tests to isolate MCP config persistence away from user home
export function setMcpConfigDirOverride(dirPath) {
  _mcpConfigDirOverride = (typeof dirPath === 'string' && dirPath.trim()) ? dirPath.trim() : '';
}

export function getLastMcpConfigError() {
  return _lastMcpConfigError;
}

// Return the resolved MCP config directory and file paths
export function getMcpConfigPaths() {
  var activeDir = resolveMcpConfigDir();
  return {
    configDir: activeDir,
    configFile: path.join(activeDir, 'mcp_servers.json')
  };
}

function ensureMcpConfigDir() {
  var configDir = resolveMcpConfigDir();
  if (!existsSync(configDir)) {
    try {
      mkdirSync(configDir, { recursive: true });
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        _lastMcpConfigError = err ? err.message : String(err);
        console.warn('[REPO:MCP] Failed creating config dir:', _lastMcpConfigError);
        return false;
      }
    }
  }
  return true;
}

async function renameConfigWithRetry(tmpPath, targetPath) {
  for (var attempt = 0; attempt <= _mcpRetryDelaysMs.length; attempt++) {
    try {
      await fs.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      var code = err && err.code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < _mcpRetryDelaysMs.length) {
        await waitMcpRetryMs(_mcpRetryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
}

// Read MCP configuration JSON from active MCP config path
export async function readMcpConfigFile() {
  var configFile = resolveMcpConfigFile();
  if (!existsSync(configFile)) {
    _lastMcpConfigError = '';
    return { exists: false, ok: true, corrupted: false, data: { servers: {} } };
  }
  try {
    var content = await fs.readFile(configFile, 'utf8');
    var loaded = JSON.parse(content);
    _lastMcpConfigError = '';
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      var normalized = loaded.servers && typeof loaded.servers === 'object'
        ? loaded
        : Object.assign({}, loaded, { servers: {} });
      return { exists: true, ok: true, corrupted: false, data: normalized };
    }
    return { exists: true, ok: false, corrupted: true, error: 'MCP config root must be a JSON object', data: null };
  } catch (err) {
    var errMsg = err ? err.message : String(err);
    _lastMcpConfigError = errMsg;
    console.warn('[REPO:MCP] Error reading MCP config:', errMsg);
    return { exists: true, ok: false, corrupted: true, error: errMsg, data: null };
  }
}

// Atomically write MCP configuration JSON to active MCP config path
export async function writeMcpConfigFile(cfg) {
  _lastMcpConfigError = '';
  if (!ensureMcpConfigDir()) {
    return false;
  }
  var configFile = resolveMcpConfigFile();
  if (cfg && cfg._readOnlyCorruptConfig === true) {
    _lastMcpConfigError = 'Refusing to overwrite unreadable or corrupt MCP configuration file';
    console.warn('[REPO:MCP] ' + _lastMcpConfigError);
    return false;
  }
  if (existsSync(configFile)) {
    var existingProbe = await readMcpConfigFile();
    if (existingProbe.exists && !existingProbe.ok) {
      _lastMcpConfigError = 'Existing MCP config could not be read safely: ' + (existingProbe.error || 'corrupt file');
      console.warn('[REPO:MCP] ' + _lastMcpConfigError);
      return false;
    }
  }
  _mcpWriteCounter += 1;
  var tmpFile = configFile + '.tmp.' + process.pid + '.' + _mcpWriteCounter;
  try {
    var cleanCfg = cfg && typeof cfg === 'object' ? Object.assign({}, cfg) : { servers: {} };
    delete cleanCfg._readOnlyCorruptConfig;
    var data = JSON.stringify(cleanCfg, null, 2);
    await fs.writeFile(tmpFile, data, 'utf8');
    await renameConfigWithRetry(tmpFile, configFile);
    return true;
  } catch (err) {
    _lastMcpConfigError = err ? err.message : String(err);
    console.warn('[REPO:MCP] Error saving MCP config:', _lastMcpConfigError);
    try {
      await fs.unlink(tmpFile);
    } catch (cleanErr) {
      console.debug('[REPO:MCP] Temp cleanup note:', cleanErr ? cleanErr.message : cleanErr);
    }
    return false;
  }
}
