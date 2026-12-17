// mcpConnectionService.js
// Manages MCP server connections, lifecycle toggles, built-in tool toggles, and server summaries.
// Pure functions, traditional function declarations only.

import * as tr from '../../tools/toolRegistry.js';
import { createMcpClient } from '../../mcp/mcpClient.js';
import * as bi from '../browser/browserInstaller.js';
import * as mc from './mcpConfigService.js';
import * as mt from './mcpToolsRegistry.js';
import * as ms from './mcpMemoryScopeService.js';

// ==========================================
// MCP SERVER CONNECTIONS & LIFECYCLE
// ==========================================

function scheduleToolsListRefresh(serverId, client) {
  var state = mc.getMcpRuntimeState();
  state.listChangedTimers = state.listChangedTimers || {};
  if (state.listChangedTimers[serverId]) {
    clearTimeout(state.listChangedTimers[serverId]);
  }
  state.listChangedTimers[serverId] = setTimeout(async function runToolsListRefresh() {
    delete state.listChangedTimers[serverId];
    if (state.activeClients[serverId] !== client) return;
    try {
      var cfg = await mc.loadConfig();
      if (state.activeClients[serverId] !== client) return;
      var latestCfg = (cfg && cfg.servers && cfg.servers[serverId]) || { id: serverId, name: serverId };
      await mt.registerServerTools(client, latestCfg);
    } catch (refreshErr) {
      console.warn('[MCP] Failed dynamic tools/list refresh for ' + serverId + ':', refreshErr ? refreshErr.message : refreshErr);
    }
  }, 150);
}

export async function startServer(serverConfig) {
  var state = mc.getMcpRuntimeState();
  state.reconnectServerFn = startServer;
  var serverId = serverConfig.id || serverConfig.name;
  if (state.pendingStartPromises[serverId]) {
    return state.pendingStartPromises[serverId];
  }

  async function doStartServer() {
    var clientConfig = Object.assign({}, serverConfig);

    if (serverId === 'puppeteer') {
      clientConfig.env = Object.assign({}, clientConfig.env || {});
      if (!clientConfig.env.PUPPETEER_EXECUTABLE_PATH && !process.env.PUPPETEER_EXECUTABLE_PATH) {
        var detectedBrowser = bi.detectSystemBrowser();
        if (detectedBrowser) {
          clientConfig.env.PUPPETEER_EXECUTABLE_PATH = detectedBrowser;
        }
      }
    }

    if (serverId === 'memory') {
      ms.applyMemoryServerIsolationEnv(clientConfig, serverId);
    }

    if (serverId === 'web-fetch' || (clientConfig.args && clientConfig.args.length > 0 && typeof clientConfig.args[0] === 'string' && clientConfig.args[0].indexOf('fetchServer.cjs') !== -1)) {
      clientConfig.command = clientConfig.command || 'node';
      clientConfig.args = [mc.getBuiltinFetchServerPath()].concat((clientConfig.args || []).slice(1));
    }

    if (state.activeClients[serverId]) {
      try {
        state.activeClients[serverId].stop();
      } catch (catchErr) {
        console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
      }
      delete state.activeClients[serverId];
    }

    var client = createMcpClient(clientConfig);
    client.setDisconnectHandler(function onClientDisconnect(info) {
      if (state.activeClients[serverId] !== client) return;
      state.discoveries?.delete(serverId);
      var cur = state.serverStatusMap[serverId] || { tools: [], toolCount: 0 };
      state.serverStatusMap[serverId] = {
        connected: false,
        connecting: false,
        error: (info && info.reason) || 'MCP server disconnected',
        tools: cur.tools || [],
        toolCount: (cur.tools && cur.tools.length) || cur.toolCount || 0
      };
    });
    client.setNotificationHandler(function onClientNotification(msg) {
      if (state.activeClients[serverId] !== client) return;
      if (state.pendingStartPromises[serverId]) return;
      if (msg && msg.method === 'notifications/tools/list_changed') {
        scheduleToolsListRefresh(serverId, client);
      }
    });
    state.activeClients[serverId] = client;

    try {
      state.serverStatusMap[serverId] = {
        connected: false,
        connecting: true,
        error: null,
        tools: [],
        toolCount: 0
      };

      await client.start();
      if (state.activeClients[serverId] !== client) throw new Error('[MCP] Start cancelled');
      var tools = await mt.registerServerTools(client, serverConfig);
      return { success: true, tools: tools };
    } catch (err) {
      if (state.activeClients[serverId] !== client) return { success: false, error: 'Start cancelled' };
      try {
        client.stop();
      } catch (stopErr) {
        console.debug('[MCP] Failed start cleanup stop error:', stopErr ? stopErr.message : stopErr);
      }
      delete state.activeClients[serverId];
      tr.unregisterMcpServer(serverId);
      state.serverStatusMap[serverId] = {
        connected: false,
        connecting: false,
        error: err.message || String(err),
        tools: [],
        toolCount: 0
      };
      return { success: false, error: err.message || String(err) };
    }
  }

  var start = doStartServer();
  state.pendingStartPromises[serverId] = start;
  try {
    return await start;
  } finally {
    if (state.pendingStartPromises[serverId] === start) delete state.pendingStartPromises[serverId];
  }
}

export function stopServer(serverId) {
  var state = mc.getMcpRuntimeState();
  state.serverGenerations.set(serverId, (state.serverGenerations.get(serverId) || 0) + 1);
  state.discoveries?.delete(serverId);
  delete state.pendingStartPromises[serverId];
  if (state.listChangedTimers && state.listChangedTimers[serverId]) {
    clearTimeout(state.listChangedTimers[serverId]);
    delete state.listChangedTimers[serverId];
  }
  if (state.activeClients[serverId]) {
    try {
      state.activeClients[serverId].stop();
    } catch (catchErr) {
      console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
    delete state.activeClients[serverId];
  }
  tr.unregisterMcpServer(serverId);
  if (state.serverStatusMap[serverId]) {
    state.serverStatusMap[serverId].connected = false;
    state.serverStatusMap[serverId].connecting = false;
    state.serverStatusMap[serverId].tools = [];
    state.serverStatusMap[serverId].toolCount = 0;
  }
}

export async function addServer(serverData) {
  var runtime = mc.getMcpRuntimeState();
  var generation = runtime.generation;
  if (!serverData || !serverData.name) {
    throw new Error('Server name is required');
  }

  var cfg = await mc.loadConfig();
  var baseId = serverData.id || serverData.name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (cfg.servers && cfg.servers[baseId] && cfg.servers[baseId].builtin) {
    throw new Error('Built-in server ID "' + baseId + '" cannot be overwritten.');
  }
  var id = baseId;
  if (!serverData.id && !serverData.overwrite && cfg.servers && cfg.servers[id]) {
    var suffix = 2;
    while (cfg.servers[baseId + '_' + suffix]) {
      suffix++;
    }
    id = baseId + '_' + suffix;
  }
  serverData.id = id;
  if (serverData.enabled === undefined) {
    serverData.enabled = true;
  }
  if (!serverData.disabledTools) {
    serverData.disabledTools = [];
  }

  cfg.servers[id] = serverData;
  await mc.saveConfigOrThrow(cfg, 'add ' + id);

  var result = generation === runtime.generation && serverData.enabled !== false
    ? await startServer(serverData) : { success: false, disabled: true };
  return {
    id: id,
    server: serverData,
    result: result
  };
}

export async function removeServer(serverId) {
  var state = mc.getMcpRuntimeState();
  var cfg = await mc.loadConfig();
  if (cfg.servers && cfg.servers[serverId] && cfg.servers[serverId].builtin) {
    throw new Error('Built-in server "' + serverId + '" cannot be removed. You can disable it instead.');
  }

  if (cfg.servers && cfg.servers[serverId]) {
    delete cfg.servers[serverId];
    await mc.saveConfigOrThrow(cfg, 'remove ' + serverId);
  }
  stopServer(serverId);
  delete state.serverStatusMap[serverId];
  return true;
}

export async function toggleServer(serverId, enabled) {
  var runtime = mc.getMcpRuntimeState();
  var generation = runtime.generation;
  var version = runtime.serverGenerations.get(serverId);
  var cfg = await mc.loadConfig();
  if (!cfg.servers || !cfg.servers[serverId]) {
    throw new Error('Server not found: ' + serverId);
  }

  cfg.servers[serverId].enabled = !!enabled;
  await mc.saveConfigOrThrow(cfg, 'toggle ' + serverId);

  if (enabled) {
    if (generation !== runtime.generation || version !== runtime.serverGenerations.get(serverId)) {
      return { success: false, error: 'Start cancelled' };
    }
    return await startServer(cfg.servers[serverId]);
  }
  stopServer(serverId);
  return { success: true, disabled: true };
}

export async function toggleServerTool(serverId, toolName, enabled) {
  var state = mc.getMcpRuntimeState();
  var cfg = await mc.loadConfig();
  if (!cfg.servers || !cfg.servers[serverId]) {
    throw new Error('Server not found: ' + serverId);
  }

  var s = cfg.servers[serverId];
  s.disabledTools = s.disabledTools || [];

  if (enabled) {
    var newDisabled = [];
    for (var i = 0; i < s.disabledTools.length; i++) {
      if (s.disabledTools[i] !== toolName) {
        newDisabled.push(s.disabledTools[i]);
      }
    }
    s.disabledTools = newDisabled;
  } else {
    var exists = false;
    for (var j = 0; j < s.disabledTools.length; j++) {
      if (s.disabledTools[j] === toolName) {
        exists = true;
        break;
      }
    }
    if (!exists) {
      s.disabledTools.push(toolName);
    }
  }

  await mc.saveConfigOrThrow(cfg, 'toggleTool ' + toolName);

  state.discoveries?.delete(serverId);
  var status = state.serverStatusMap[serverId];
  var namespacedName = 'mcp__' + serverId + '__' + toolName;
  if (status && status.tools) {
    for (var k = 0; k < status.tools.length; k++) {
      if (status.tools[k].name === toolName) {
        status.tools[k].enabled = !!enabled;
        if (enabled) {
          if (status.connected && state.activeClients[serverId] && status.tools[k].descriptor) {
            tr.register(status.tools[k].descriptor);
          }
        } else {
          tr.unregister(namespacedName);
        }
        break;
      }
    }
  }

  return { success: true, serverId: serverId, toolName: toolName, enabled: !!enabled };
}

export async function refreshServer(serverId) {
  var runtime = mc.getMcpRuntimeState();
  var generation = runtime.generation;
  var version = runtime.serverGenerations.get(serverId);
  var cfg = await mc.loadConfig();
  if (runtime.generation !== generation || runtime.serverGenerations.get(serverId) !== version) {
    return { success: false, error: 'Refresh cancelled' };
  }
  if (!cfg.servers || !cfg.servers[serverId]) {
    throw new Error('Server not found: ' + serverId);
  }
  var state = mc.getMcpRuntimeState();
  var client = state.activeClients[serverId];
  if (cfg.servers[serverId].enabled === false) return { success: false, disabled: true };
  if (client && state.serverStatusMap[serverId]?.connected) {
    var tools = await mt.registerServerTools(client, cfg.servers[serverId]);
    return { success: true, tools };
  }
  return await startServer(cfg.servers[serverId]);
}

export async function toggleBuiltinTool(toolName, enabled) {
  var cfg = await mc.loadConfig();
  cfg.disabledBuiltinTools = cfg.disabledBuiltinTools || [];

  if (enabled) {
    var newArr = [];
    for (var i = 0; i < cfg.disabledBuiltinTools.length; i++) {
      if (cfg.disabledBuiltinTools[i] !== toolName) {
        newArr.push(cfg.disabledBuiltinTools[i]);
      }
    }
    cfg.disabledBuiltinTools = newArr;
  } else {
    var exists = false;
    for (var j = 0; j < cfg.disabledBuiltinTools.length; j++) {
      if (cfg.disabledBuiltinTools[j] === toolName) {
        exists = true;
        break;
      }
    }
    if (!exists) {
      cfg.disabledBuiltinTools.push(toolName);
    }
  }

  await mc.saveConfigOrThrow(cfg, 'toggleBuiltinTool ' + toolName);
  tr.setDisabledBuiltinTools(cfg.disabledBuiltinTools);
  return { success: true, toolName: toolName, enabled: !!enabled };
}

export async function toggleAllBuiltinTools(enabled) {
  var cfg = await mc.loadConfig();
  if (enabled) {
    cfg.disabledBuiltinTools = [];
  } else {
    var allTools = tr.listBuiltinTools();
    var allNames = [];
    for (var i = 0; i < allTools.length; i++) {
      allNames.push(allTools[i].name);
    }
    cfg.disabledBuiltinTools = allNames;
  }
  await mc.saveConfigOrThrow(cfg, 'toggleAllBuiltinTools');
  tr.setDisabledBuiltinTools(cfg.disabledBuiltinTools);
  return { success: true, enabled: !!enabled };
}

export function getBuiltinAgentTools() {
  return tr.listBuiltinTools();
}

export async function getServersSummary() {
  var state = mc.getMcpRuntimeState();
  var cfg = await mc.loadConfig();
  var servers = cfg.servers || {};
  var summary = [];

  for (var id in servers) {
    var s = servers[id];
    var status = state.serverStatusMap[id] || {
      connected: false,
      connecting: false,
      error: null,
      tools: [],
      toolCount: 0
    };

    var cleanTools = [];
    if (status.tools) {
      for (var ti = 0; ti < status.tools.length; ti++) {
        var tObj = status.tools[ti];
        cleanTools.push({
          name: tObj.name,
          namespacedName: tObj.namespacedName,
          description: tObj.description,
          parameters: tObj.parameters,
          required: tObj.required,
          enabled: tObj.enabled !== false
        });
      }
    }

    summary.push({
      id: id,
      name: s.name || id,
      description: s.description || '',
      builtin: !!s.builtin,
      transport: s.transport || 'stdio',
      command: s.command || '',
      args: s.args || [],
      url: s.url || '',
      env: s.env || {},
      enabled: s.enabled !== false,
      alwaysAllow: !!s.alwaysAllow,
      disabledTools: s.disabledTools || [],
      connected: status.connected,
      connecting: status.connecting || false,
      error: status.error,
      tools: cleanTools,
      toolCount: cleanTools.length
    });
  }

  return summary;
}

export async function initMcpManager() {
  var state = mc.getMcpRuntimeState();
  if (state.isInitialized) return;

  var generation = state.generation;
  var cfg = await mc.loadConfig();
  if (generation !== state.generation) return;
  var servers = cfg.servers || {};
  var startPromises = [];

  for (var id in servers) {
    var s = servers[id];
    if (s && s.enabled !== false) {
      startPromises.push(startServer(s).catch(function onStartErr(err) {
        console.warn('[MCP MANAGER] Startup error for ' + id + ':', err.message);
      }));
    }
  }
  await Promise.allSettled(startPromises);
  if (generation === state.generation) state.isInitialized = true;
}

export function stopAllServers() {
  var state = mc.getMcpRuntimeState();
  // Invalidate reconnects already waiting on configuration or transport setup.
  state.generation++;
  state.serverGenerations.clear();
  state.reconnectServerFn = null;
  if (state.listChangedTimers) {
    for (var tid in state.listChangedTimers) {
      clearTimeout(state.listChangedTimers[tid]);
    }
    state.listChangedTimers = {};
  }
  for (var id in state.activeClients) {
    try {
      state.activeClients[id].stop();
    } catch (catchErr) {
      console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr);
    }
    tr.unregisterMcpServer(id);
  }
  state.discoveries?.clear();
  state.pendingStartPromises = {};
  state.activeClients = {};
  state.serverStatusMap = {};
  state.isInitialized = false;
}
