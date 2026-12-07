// mcpServerController.js
// Pure controller routing MCP server load, add, remove, toggle, and refresh requests.
// Pure functions, traditional function declarations only.

import * as mm from '../../mcp/mcpManager.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// MCP SERVER LIFECYCLE CONTROLLER
// ==========================================

async function sendMcpSnapshot(webview, extraFields) {
  var mcpList = await mm.getServersSummary();
  var bTools = mm.getBuiltinAgentTools();
  var payload = Object.assign({
    type: 'mcpServersLoaded',
    servers: mcpList,
    builtinAgentTools: bTools
  }, extraFields || {});
  wr.postWebviewMessage(webview, payload, '[MCP]');
}

export async function handleLoadMcpServers(message, webview) {
  try {
    await sendMcpSnapshot(webview);
  } catch (mcpErr) {
    console.error('[MCP] Failed to load MCP servers:', mcpErr ? mcpErr.message : mcpErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: mcpErr ? mcpErr.message : String(mcpErr) }, '[MCP]');
  }
}

export async function handleAddMcpServer(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    await mm.addServer(message.server);
    await sendMcpSnapshot(webview, { success: true, message: 'MCP server added successfully' });
  } catch (addErr) {
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: addErr ? addErr.message : String(addErr) }, '[MCP]');
  }
}

export async function handleRemoveMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mm.removeServer(message.serverId);
    await sendMcpSnapshot(webview);
  } catch (remErr) {
    console.error('[MCP] Failed to remove MCP server:', remErr ? remErr.message : remErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: remErr ? remErr.message : String(remErr) }, '[MCP]');
  }
}

export async function handleToggleMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mm.toggleServer(message.serverId, message.enabled);
    await sendMcpSnapshot(webview);
  } catch (togErr) {
    console.error('[MCP] Failed to toggle MCP server:', togErr ? togErr.message : togErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: togErr ? togErr.message : String(togErr) }, '[MCP]');
  }
}

export async function handleRefreshMcpServer(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId) return;
  try {
    await mm.refreshServer(message.serverId);
    await sendMcpSnapshot(webview);
  } catch (refErr) {
    console.error('[MCP] Failed to refresh MCP server:', refErr ? refErr.message : refErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: refErr ? refErr.message : String(refErr) }, '[MCP]');
  }
}
