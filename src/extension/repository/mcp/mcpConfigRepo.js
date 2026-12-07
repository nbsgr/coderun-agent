// ==========================================
// MCP SERVER CONFIG FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync, mkdirSync } from 'fs';
import * as path from 'path';
import * as os from 'os';

var CONFIG_DIR = path.join(os.homedir(), '.coderun');
var CONFIG_FILE = path.join(CONFIG_DIR, 'mcp_servers.json');

// Return the resolved MCP config directory and file paths
export function getMcpConfigPaths() {
  return {
    configDir: CONFIG_DIR,
    configFile: CONFIG_FILE
  };
}

function ensureMcpConfigDir() {
  if (!existsSync(CONFIG_DIR)) {
    try {
      mkdirSync(CONFIG_DIR, { recursive: true });
    } catch (err) {
      if (err && err.code !== 'EEXIST') {
        console.warn('[REPO:MCP] Failed creating config dir:', err.message);
      }
    }
  }
}

// Read MCP configuration JSON from ~/.coderun/mcp_servers.json
export async function readMcpConfigFile() {
  ensureMcpConfigDir();
  if (!existsSync(CONFIG_FILE)) {
    return { exists: false, data: { servers: {} } };
  }
  try {
    var content = await fs.readFile(CONFIG_FILE, 'utf8');
    var loaded = JSON.parse(content);
    if (loaded && typeof loaded === 'object' && loaded.servers) {
      return { exists: true, data: loaded };
    }
    return { exists: true, data: { servers: {} } };
  } catch (err) {
    console.warn('[REPO:MCP] Error reading MCP config:', err ? err.message : err);
    return { exists: true, data: { servers: {} } };
  }
}

// Write MCP configuration JSON to ~/.coderun/mcp_servers.json
export async function writeMcpConfigFile(cfg) {
  ensureMcpConfigDir();
  try {
    var data = JSON.stringify(cfg || { servers: {} }, null, 2);
    await fs.writeFile(CONFIG_FILE, data, 'utf8');
    return true;
  } catch (err) {
    console.warn('[REPO:MCP] Error saving MCP config:', err ? err.message : err);
    return false;
  }
}
