// mcphandler.js (extension side)
// Handles Model Context Protocol (MCP) server lifecycle & tool enablement
// Strict traditional function declarations only

import * as mcpManager from '../mcp/mcpManager.js';

function postMcpMessage(webview, payload) {
  if (webview && typeof webview.postMessage === 'function') {
    try {
      webview.postMessage(payload);
    } catch (postErr) {
      console.debug('[MCP] PostMessage skipped:', postErr ? postErr.message : postErr);
    }
  }
}

export async function handleLoadMcpServers(message, webview) {
  try {
    var mcpList = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: mcpList,
      builtinAgentTools: bTools
    });
  } catch (mcpErr) {
    console.error('[MCP] Failed to load MCP servers:', mcpErr ? mcpErr.message : mcpErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: mcpErr ? mcpErr.message : String(mcpErr) });
  }
}

export async function handleAddMcpServer(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    await mcpManager.addServer(message.server);
    var updatedServers = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: updatedServers,
      builtinAgentTools: bTools,
      success: true,
      message: 'MCP server added successfully'
    });
  } catch (addErr) {
    postMcpMessage(webview, {
      type: 'mcpServerError',
      error: addErr ? addErr.message : String(addErr)
    });
  }
}

export async function handleRemoveMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mcpManager.removeServer(message.serverId);
    var remainingServers = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: remainingServers,
      builtinAgentTools: bTools
    });
  } catch (remErr) {
    console.error('[MCP] Failed to remove MCP server:', remErr ? remErr.message : remErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: remErr ? remErr.message : String(remErr) });
  }
}

export async function handleToggleMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mcpManager.toggleServer(message.serverId, message.enabled);
    var toggledServers = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: toggledServers,
      builtinAgentTools: bTools
    });
  } catch (togErr) {
    console.error('[MCP] Failed to toggle MCP server:', togErr ? togErr.message : togErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: togErr ? togErr.message : String(togErr) });
  }
}

export async function handleToggleMcpTool(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId || !message.toolName) return;
  try {
    await mcpManager.toggleServerTool(message.serverId, message.toolName, message.enabled);
    var toolToggledServers = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: toolToggledServers,
      builtinAgentTools: bTools
    });
  } catch (toolTogErr) {
    console.error('[MCP] Failed to toggle MCP tool:', toolTogErr ? toolTogErr.message : toolTogErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: toolTogErr ? toolTogErr.message : String(toolTogErr) });
  }
}

export async function handleToggleBuiltinTool(message, webview) {
  if (!message || typeof message !== 'object' || !message.toolName) return;
  try {
    await mcpManager.toggleBuiltinTool(message.toolName, message.enabled);
    var currentServers = await mcpManager.getServersSummary();
    var updatedBuiltinTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: currentServers,
      builtinAgentTools: updatedBuiltinTools
    });
  } catch (builtinToolErr) {
    console.error('[MCP] Failed to toggle builtin agent tool:', builtinToolErr ? builtinToolErr.message : builtinToolErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: builtinToolErr ? builtinToolErr.message : String(builtinToolErr) });
  }
}

export async function handleToggleAllBuiltinTools(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    await mcpManager.toggleAllBuiltinTools(message.enabled);
    var curServers = await mcpManager.getServersSummary();
    var allBTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: curServers,
      builtinAgentTools: allBTools
    });
  } catch (allBuiltinErr) {
    console.error('[MCP] Failed to toggle all builtin agent tools:', allBuiltinErr ? allBuiltinErr.message : allBuiltinErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: allBuiltinErr ? allBuiltinErr.message : String(allBuiltinErr) });
  }
}

export async function handleRefreshMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mcpManager.refreshServer(message.serverId);
    var refreshedServers = await mcpManager.getServersSummary();
    var bTools = mcpManager.getBuiltinAgentTools();
    postMcpMessage(webview, {
      type: 'mcpServersLoaded',
      servers: refreshedServers,
      builtinAgentTools: bTools
    });
  } catch (refErr) {
    console.error('[MCP] Failed to refresh MCP server:', refErr ? refErr.message : refErr);
    postMcpMessage(webview, { type: 'mcpServerError', error: refErr ? refErr.message : String(refErr) });
  }
}
