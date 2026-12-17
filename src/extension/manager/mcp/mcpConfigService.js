// mcpConfigService.js
// Manages MCP shared runtime state, built-in server defaults, and MCP config persistence.
// Pure functions, traditional function declarations only.

import { existsSync } from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as tr from '../../tools/toolRegistry.js';
import * as mr from '../../repository/mcp/mcpConfigRepo.js';

var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var BUILTIN_FETCH_SERVER = path.resolve(__dirname, '..', '..', 'mcp', 'builtinServers', 'fetchServer.cjs');
var PORTABLE_FETCH_SERVER_PATH = './src/extension/mcp/builtinServers/fetchServer.cjs';

var BUILTIN_SERVERS = {
  'web-fetch': {
    id: 'web-fetch',
    name: 'Web Fetcher',
    description: 'Fetch web pages, convert HTML to markdown, and extract content',
    transport: 'stdio',
    command: 'node',
    args: [PORTABLE_FETCH_SERVER_PATH],
    enabled: false,
    builtin: true,
    alwaysAllow: false,
    disabledTools: []
  },
  'memory': {
    id: 'memory',
    name: 'Memory Graph',
    description: 'Persistent knowledge graph memory across sessions and conversations',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    enabled: false,
    builtin: true,
    alwaysAllow: false,
    disabledTools: []
  },
  'puppeteer': {
    id: 'puppeteer',
    name: 'Puppeteer Browser',
    description: 'Headless browser automation, website navigation, and screenshots',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-puppeteer'],
    enabled: false,
    builtin: true,
    alwaysAllow: false,
    disabledTools: []
  }
};

var mcpRuntimeState = {
  activeClients: {},
  serverStatusMap: {},
  pendingStartPromises: {},
  listChangedTimers: {},
  generation: 0,
  serverGenerations: new Map(),
  reconnectServerFn: null,
  isInitialized: false
};

// ==========================================
// MCP SHARED STATE & CONFIGURATION STORAGE
// ==========================================

export function getMcpRuntimeState() {
  return mcpRuntimeState;
}

export function getBuiltinFetchServerPath() {
  return BUILTIN_FETCH_SERVER;
}

export async function loadConfig() {
  var readResult = await mr.readMcpConfigFile();
  var isCorrupt = Boolean(readResult && readResult.exists && readResult.ok === false);
  var parsed = (readResult && readResult.data && typeof readResult.data === 'object')
    ? readResult.data
    : { servers: {} };
  if (!parsed.servers || typeof parsed.servers !== 'object') {
    parsed.servers = {};
  }

  var modified = false;
  for (var bId in BUILTIN_SERVERS) {
    if (!parsed.servers[bId]) {
      parsed.servers[bId] = Object.assign({}, BUILTIN_SERVERS[bId]);
      modified = true;
    } else {
      parsed.servers[bId].builtin = true;
      if (parsed.servers[bId].description && /\(100%\s*Free\)/i.test(parsed.servers[bId].description)) {
        parsed.servers[bId].description = parsed.servers[bId].description.replace(/\s*\(100%\s*Free\)/gi, '').trim();
        modified = true;
      }
      if (!parsed.servers[bId].description && BUILTIN_SERVERS[bId].description) {
        parsed.servers[bId].description = BUILTIN_SERVERS[bId].description;
      }
      if (!parsed.servers[bId].disabledTools) {
        parsed.servers[bId].disabledTools = [];
      }
    }
  }

  if (parsed.servers['web-fetch']) {
    var wf = parsed.servers['web-fetch'];
    var firstArg = (wf.args && wf.args[0]) ? String(wf.args[0]) : '';
    if (wf.command === 'uvx' || !wf.args || firstArg === 'mcp-server-fetch' || firstArg.indexOf('fetchServer.cjs') !== -1) {
      if (firstArg !== PORTABLE_FETCH_SERVER_PATH || wf.command !== 'node') {
        wf.command = 'node';
        wf.args = [PORTABLE_FETCH_SERVER_PATH];
        modified = true;
      }
    }
  }

  if (!parsed.disabledBuiltinTools) {
    parsed.disabledBuiltinTools = [];
  }
  tr.setDisabledBuiltinTools(parsed.disabledBuiltinTools);

  if (isCorrupt) {
    parsed._readOnlyCorruptConfig = true;
    console.warn('[MCP] Existing MCP config file is unreadable; skipping automatic overwrite:', readResult.error || 'corrupt JSON');
    return parsed;
  }

  var activeConfigFile = mr.getMcpConfigPaths().configFile;
  if (modified || !existsSync(activeConfigFile)) {
    try {
      await saveConfig(parsed);
    } catch (catchErr) {
      console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
  }

  return parsed;
}

export async function saveConfig(cfg) {
  return await mr.writeMcpConfigFile(cfg);
}

// Persist MCP config and throw an actionable error when writing fails.
export async function saveConfigOrThrow(cfg, actionLabel) {
  var ok = await mr.writeMcpConfigFile(cfg);
  if (!ok) {
    var reason = mr.getLastMcpConfigError ? mr.getLastMcpConfigError() : '';
    var prefix = actionLabel ? 'Failed to save MCP configuration (' + actionLabel + ')' : 'Failed to save MCP configuration';
    throw new Error(reason ? prefix + ': ' + reason : prefix);
  }
  return true;
}
