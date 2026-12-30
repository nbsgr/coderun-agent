// ==========================================
// ADD MCP SERVER AGENT TOOL
// ==========================================

import * as mo from '../permissionModes.js';
import * as mm from '../../mcp/mcpManager.js';
import * as pi from '../../mcp/mcpPackageInstaller.js';

// Validate and normalize incoming tool arguments into an mcpManager.addServer payload
function validateAndNormalizeServerInput(args, existingServers) {
  if (!args || typeof args !== 'object') {
    return { valid: false, error: 'Invalid arguments: expected an object.' };
  }

  var rawName = typeof args.name === 'string' ? args.name.trim() : '';
  if (!rawName) {
    return { valid: false, error: 'Server name is required.' };
  }

  var sanitizedId = rawName.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (!sanitizedId || /^_+$/.test(sanitizedId)) {
    return { valid: false, error: 'Server name must contain at least one alphanumeric character.' };
  }

  // Prevent overwriting built-in servers or silently duplicating an already-configured ID
  if (Array.isArray(existingServers)) {
    for (var i = 0; i < existingServers.length; i++) {
      var existing = existingServers[i];
      if (!existing) continue;
      if (existing.id === sanitizedId) {
        if (existing.builtin) {
          return { valid: false, error: 'Built-in server ID "' + sanitizedId + '" cannot be overwritten.' };
        }
        return {
          valid: false,
          error: 'An MCP server with ID "' + sanitizedId + '" already exists. Call list_mcp_servers to inspect existing servers or choose a different name.'
        };
      }
    }
  }

  var transport = typeof args.transport === 'string' ? args.transport.trim().toLowerCase() : 'stdio';
  if (transport !== 'stdio' && transport !== 'sse' && transport !== 'http') {
    return { valid: false, error: 'Invalid transport "' + transport + '". Expected one of: stdio, sse, http.' };
  }

  // Enforce alwaysAllow: false on agent-added servers so the active chat policy governs discovered tools
  var serverData = {
    id: sanitizedId,
    name: rawName,
    transport: transport,
    alwaysAllow: false,
    enabled: true,
    disabledTools: []
  };

  if (typeof args.description === 'string' && args.description.trim()) {
    serverData.description = args.description.trim();
  }

  if (args.timeout !== undefined && args.timeout !== null) {
    var timeoutNum = Number(args.timeout);
    if (!Number.isInteger(timeoutNum) || timeoutNum < 1 || timeoutNum > 300) {
      return { valid: false, error: 'Invalid timeout: expected an integer between 1 and 300 seconds.' };
    }
    serverData.timeout = timeoutNum;
  }

  if (transport === 'stdio') {
    var cmd = typeof args.command === 'string' ? args.command.trim() : '';
    if (!cmd) {
      return { valid: false, error: 'Command is required for stdio MCP servers (e.g. "npx", "node", "python", "uvx").' };
    }
    serverData.command = cmd;

    var normalizedArgs = [];
    if (args.args !== undefined && args.args !== null) {
      if (!Array.isArray(args.args)) {
        return { valid: false, error: 'Invalid args: expected an array of strings.' };
      }
      for (var ai = 0; ai < args.args.length; ai++) {
        normalizedArgs.push(String(args.args[ai]));
      }
    }
    serverData.args = normalizedArgs;

    if (args.env !== undefined && args.env !== null) {
      if (typeof args.env !== 'object' || Array.isArray(args.env)) {
        return { valid: false, error: 'Invalid env: expected a key-value object.' };
      }
      var cleanEnv = {};
      var envKeys = Object.keys(args.env);
      for (var ei = 0; ei < envKeys.length; ei++) {
        var ek = envKeys[ei].trim();
        if (ek) {
          cleanEnv[ek] = String(args.env[envKeys[ei]] === undefined || args.env[envKeys[ei]] === null ? '' : args.env[envKeys[ei]]);
        }
      }
      if (Object.keys(cleanEnv).length > 0) {
        serverData.env = cleanEnv;
      }
    }

    if (typeof args.cwd === 'string' && args.cwd.trim()) {
      serverData.cwd = args.cwd.trim();
    }
  } else {
    var rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
    if (!rawUrl) {
      return { valid: false, error: 'URL is required for ' + transport + ' MCP servers.' };
    }
    try {
      var parsedUrl = new URL(rawUrl);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { valid: false, error: 'Invalid URL protocol "' + parsedUrl.protocol + '". Only http: and https: are supported.' };
      }
    } catch (urlErr) {
      return { valid: false, error: 'Invalid MCP server URL: ' + (urlErr ? urlErr.message : rawUrl) };
    }
    serverData.url = rawUrl;

    if (args.headers !== undefined && args.headers !== null) {
      if (typeof args.headers !== 'object' || Array.isArray(args.headers)) {
        return { valid: false, error: 'Invalid headers: expected a key-value object.' };
      }
      var cleanHeaders = {};
      var headerKeys = Object.keys(args.headers);
      for (var hi = 0; hi < headerKeys.length; hi++) {
        var hk = headerKeys[hi].trim();
        if (hk) {
          cleanHeaders[hk] = String(args.headers[headerKeys[hi]] === undefined || args.headers[headerKeys[hi]] === null ? '' : args.headers[headerKeys[hi]]);
        }
      }
      if (Object.keys(cleanHeaders).length > 0) {
        serverData.headers = cleanHeaders;
      }
    }
  }

  return { valid: true, serverData: serverData };
}

// Format concise connection result and newly registered MCP tool names for the LLM
function formatAddedServerResult(addOutcome, serverData) {
  var serverId = (addOutcome && addOutcome.id) || serverData.id;
  var connRes = (addOutcome && addOutcome.result) || {};
  var connected = Boolean(connRes.success);
  var rawTools = Array.isArray(connRes.tools) ? connRes.tools : [];
  var toolSummaries = [];

  for (var i = 0; i < rawTools.length; i++) {
    var t = rawTools[i];
    if (!t || t.enabled === false) continue;
    toolSummaries.push({
      name: t.name,
      namespacedName: t.namespacedName || ('mcp__' + serverId + '__' + t.name),
      description: t.description || ''
    });
  }

  if (!connected) {
    var errDetail = connRes.error || 'Unknown connection error';
    return {
      success: false,
      connected: false,
      tools: [],
      message: 'MCP server "' + serverData.name + '" (id: ' + serverId + ') failed to connect and was not saved: ' + errDetail
    };
  }

  var lines = [
    'MCP server "' + serverData.name + '" (id: ' + serverId + ', transport: ' + serverData.transport + ') added and connected.',
    'Discovered ' + toolSummaries.length + ' enabled tool(s):'
  ];
  for (var j = 0; j < toolSummaries.length; j++) {
    var ts = toolSummaries[j];
    lines.push('- ' + ts.namespacedName + (ts.description ? (': ' + ts.description) : ''));
  }
  if (toolSummaries.length === 0) {
    lines.push('- (none reported by server)');
  }

  return {
    success: true,
    connected: true,
    tools: toolSummaries,
    message: lines.join('\n')
  };
}

// Add, persist, and connect a new MCP server so its tools become available to the agent
export async function* addMcpServerTool(args, context) {
  var displayName = (args && typeof args.name === 'string' && args.name.trim()) ? args.name.trim() : 'unnamed';

  yield {
    type: 'action',
    action: 'add_mcp_server',
    tool: 'add_mcp_server',
    message: 'Adding MCP server: ' + displayName
  };

  try {
    var existingServers = await mm.getServersSummary();
    var validation = validateAndNormalizeServerInput(args, existingServers);
    if (!validation.valid) {
      yield {
        type: 'tool_result',
        tool: 'add_mcp_server',
        success: false,
        mcpUpdated: false,
        message: validation.error
      };
      return;
    }

    // Pre-check installable stdio packages before saving or spawning so missing packages never leave broken config entries
    var workspaceDir = (context && context.workspace) || '';
    if (validation.serverData.transport === 'stdio') {
      var pkgStatus = await pi.checkMcpPackageStatus(validation.serverData.command, validation.serverData.args, workspaceDir, { checkRegistry: true });
      if (pkgStatus.checkable && !pkgStatus.installed) {
        var installTarget = pkgStatus.pipPackageName || pkgStatus.packageName;
        if (pkgStatus.publishedOnRegistry === false) {
          yield {
            type: 'tool_result',
            tool: 'add_mcp_server',
            success: false,
            mcpUpdated: false,
            needsPackageInstall: false,
            publishedOnRegistry: false,
            ecosystem: pkgStatus.ecosystem,
            packageName: installTarget,
            moduleName: pkgStatus.packageName,
            message: 'MCP package "' + installTarget + '" (module "' + pkgStatus.packageName + '") is NOT installed and was NOT found on PyPI (404). Server "' + validation.serverData.name + '" was NOT saved.\n' +
              'Do NOT call install_mcp_package with "' + installTarget + '". Check the workspace for a local Python script or ask the user for the exact package name, file path, or URL.'
          };
          return;
        }
        yield {
          type: 'tool_result',
          tool: 'add_mcp_server',
          success: false,
          mcpUpdated: false,
          needsPackageInstall: true,
          publishedOnRegistry: pkgStatus.publishedOnRegistry !== undefined ? pkgStatus.publishedOnRegistry : null,
          ecosystem: pkgStatus.ecosystem,
          packageName: installTarget,
          moduleName: pkgStatus.packageName,
          message: 'MCP package "' + installTarget + '" (module "' + pkgStatus.packageName + '") is not installed in workspace, isolated CodeRun environment, or global ' + pkgStatus.ecosystem + '. Server "' + validation.serverData.name + '" was NOT saved.\n' +
            (mo.fullAccessActive(context?.sessionId)
              ? 'Use the requested scope or isolated by default. '
              : 'If the scope is unspecified, ask via ask_question whether to install globally, isolated or cancel. ') +
            'For a verified package, call install_mcp_package and retry add_mcp_server after installation succeeds.'
        };
        return;
      }
    }

    var addOutcome = await mm.addServer(validation.serverData);
    var formatted = formatAddedServerResult(addOutcome, validation.serverData);

    // Roll back broken server configuration if initialization/connection failed
    if (!formatted.success && addOutcome && addOutcome.id) {
      try {
        await mm.removeServer(addOutcome.id);
      } catch (rollbackErr) {
        console.warn('[TOOLS:MCP] Rollback after failed addServer skipped:', rollbackErr ? rollbackErr.message : rollbackErr);
      }
      yield {
        type: 'tool_result',
        tool: 'add_mcp_server',
        success: false,
        serverId: addOutcome.id,
        connected: false,
        tools: [],
        mcpUpdated: false,
        message: formatted.message
      };
      return;
    }

    yield {
      type: 'tool_result',
      tool: 'add_mcp_server',
      success: formatted.success,
      serverId: (addOutcome && addOutcome.id) || validation.serverData.id,
      connected: formatted.connected,
      tools: formatted.tools,
      mcpUpdated: true,
      message: formatted.message
    };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown error adding MCP server';
    console.error('[TOOLS:MCP] Failed to add MCP server:', errMsg);
    yield {
      type: 'tool_result',
      tool: 'add_mcp_server',
      success: false,
      mcpUpdated: false,
      message: 'Failed to add MCP server "' + displayName + '": ' + errMsg
    };
  }
}
