// ==========================================
// REMOVE MCP SERVER AGENT TOOL
// ==========================================

import * as mm from '../../mcp/mcpManager.js';

// Remove a custom MCP server from configuration and stop its active client
export async function* removeMcpServerTool(args, context) {
  var serverId = (args && typeof args.server_id === 'string') ? args.server_id.trim() : '';
  if (!serverId) {
    yield {
      type: 'tool_result',
      tool: 'remove_mcp_server',
      success: false,
      mcpUpdated: false,
      message: 'server_id is required.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'remove_mcp_server',
    tool: 'remove_mcp_server',
    message: 'Removing MCP server: ' + serverId
  };

  try {
    await mm.removeServer(serverId);
    yield {
      type: 'tool_result',
      tool: 'remove_mcp_server',
      success: true,
      serverId: serverId,
      mcpUpdated: true,
      message: 'Removed MCP server "' + serverId + '" and unregistered its tools.'
    };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown error removing MCP server';
    console.error('[TOOLS:MCP] Failed to remove MCP server:', errMsg);
    yield {
      type: 'tool_result',
      tool: 'remove_mcp_server',
      success: false,
      mcpUpdated: false,
      message: 'Failed to remove MCP server "' + serverId + '": ' + errMsg
    };
  }
}
