// ==========================================
// LIST MCP SERVERS AGENT TOOL
// ==========================================

import * as mm from '../../mcp/mcpManager.js';

// Mask secret environment values before exposing server summaries to the LLM
function sanitizeServerEntry(server) {
  var maskedEnvKeys = [];
  if (server && server.env && typeof server.env === 'object') {
    var keys = Object.keys(server.env);
    for (var i = 0; i < keys.length; i++) {
      maskedEnvKeys.push(keys[i]);
    }
  }

  var enabledTools = [];
  if (server && Array.isArray(server.tools)) {
    for (var ti = 0; ti < server.tools.length; ti++) {
      var t = server.tools[ti];
      if (!t || t.enabled === false) continue;
      enabledTools.push(t.namespacedName || ('mcp__' + server.id + '__' + t.name));
    }
  }

  return {
    id: server.id,
    name: server.name || server.id,
    description: server.description || '',
    builtin: Boolean(server.builtin),
    transport: server.transport || 'stdio',
    command: server.command || '',
    args: Array.isArray(server.args) ? server.args.slice() : [],
    url: server.url || '',
    envKeys: maskedEnvKeys,
    enabled: server.enabled !== false,
    alwaysAllow: Boolean(server.alwaysAllow),
    connected: Boolean(server.connected),
    connecting: Boolean(server.connecting),
    error: server.error || null,
    toolCount: server.toolCount || 0,
    tools: enabledTools
  };
}

// Format a concise human- and LLM-readable report of configured MCP servers
function formatServerListText(sanitizedServers) {
  if (!Array.isArray(sanitizedServers) || sanitizedServers.length === 0) {
    return 'No MCP servers configured.';
  }

  var lines = ['Configured MCP servers (' + sanitizedServers.length + '):'];
  for (var i = 0; i < sanitizedServers.length; i++) {
    var s = sanitizedServers[i];
    var statusLabel = s.connected
      ? 'connected'
      : (s.connecting ? 'connecting' : (s.enabled ? 'disconnected' : 'disabled'));
    var originLabel = s.builtin ? 'built-in' : 'custom';
    var target = s.transport === 'stdio'
      ? (s.command + (s.args.length > 0 ? (' ' + s.args.join(' ')) : ''))
      : s.url;
    lines.push('- ' + s.id + ' ("' + s.name + '", ' + originLabel + ', ' + s.transport + ', ' + statusLabel + ', tools: ' + s.tools.length + ')' + (target ? ' -> ' + target : ''));
    if (s.error) {
      lines.push('  error: ' + s.error);
    }
    if (s.tools.length > 0) {
      lines.push('  tools: ' + s.tools.join(', '));
    }
  }
  return lines.join('\n');
}

// List configured MCP servers, connection states, and enabled tools with secret values masked
export async function* listMcpServersTool(args, context) {
  yield {
    type: 'action',
    action: 'list_mcp_servers',
    tool: 'list_mcp_servers',
    message: 'Listing configured MCP servers'
  };

  try {
    var rawServers = await mm.getServersSummary();
    var sanitized = [];
    if (Array.isArray(rawServers)) {
      for (var i = 0; i < rawServers.length; i++) {
        if (rawServers[i]) {
          sanitized.push(sanitizeServerEntry(rawServers[i]));
        }
      }
    }

    var summaryText = formatServerListText(sanitized);
    yield {
      type: 'tool_result',
      tool: 'list_mcp_servers',
      success: true,
      count: sanitized.length,
      servers: sanitized,
      message: summaryText,
      output: summaryText
    };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown error listing MCP servers';
    console.error('[TOOLS:MCP] Failed to list MCP servers:', errMsg);
    yield {
      type: 'tool_result',
      tool: 'list_mcp_servers',
      success: false,
      message: 'Failed to list MCP servers: ' + errMsg
    };
  }
}
