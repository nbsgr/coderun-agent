// mcpToolsController.js
// Pure controller routing MCP tool and built-in agent tool enable/disable toggles.
// Pure functions, traditional function declarations only.

import * as mm from '../../mcp/mcpManager.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// MCP & BUILT-IN TOOLS CONTROLLER
// ==========================================

async function sendToolsSnapshot(webview) {
  var mcpList = await mm.getServersSummary();
  var bTools = mm.getBuiltinAgentTools();
  wr.postWebviewMessage(webview, {
    type: 'mcpServersLoaded',
    servers: mcpList,
    builtinAgentTools: bTools
  }, '[MCP]');
}

export async function handleToggleMcpTool(message, webview) {
  if (!message || typeof message !== 'object' || !message.serverId || !message.toolName) return;
  try {
    await mm.toggleServerTool(message.serverId, message.toolName, message.enabled);
    await sendToolsSnapshot(webview);
  } catch (toolTogErr) {
    console.error('[MCP] Failed to toggle MCP tool:', toolTogErr ? toolTogErr.message : toolTogErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: toolTogErr ? toolTogErr.message : String(toolTogErr) }, '[MCP]');
  }
}

export async function handleToggleBuiltinTool(message, webview) {
  if (!message || typeof message !== 'object' || !message.toolName) return;
  try {
    await mm.toggleBuiltinTool(message.toolName, message.enabled);
    await sendToolsSnapshot(webview);
  } catch (builtinToolErr) {
    console.error('[MCP] Failed to toggle builtin agent tool:', builtinToolErr ? builtinToolErr.message : builtinToolErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: builtinToolErr ? builtinToolErr.message : String(builtinToolErr) }, '[MCP]');
  }
}

export async function handleToggleAllBuiltinTools(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    await mm.toggleAllBuiltinTools(message.enabled);
    await sendToolsSnapshot(webview);
  } catch (allBuiltinErr) {
    console.error('[MCP] Failed to toggle all builtin agent tools:', allBuiltinErr ? allBuiltinErr.message : allBuiltinErr);
    wr.postWebviewMessage(webview, { type: 'mcpServerError', error: allBuiltinErr ? allBuiltinErr.message : String(allBuiltinErr) }, '[MCP]');
  }
}
