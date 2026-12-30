// mcpToolsRegistry.js
// Adapts MCP server tools into the agent tool registry and formats MCP tool prompt context.
// Pure functions, traditional function declarations only.

import * as tr from '../../tools/toolRegistry.js';
import * as tcc from '../../tools/shared/toolConcurrencyClassifier.js';
import * as mm from '../../media/mediaManager.js';
import * as mc from './mcpConfigService.js';
import * as mr from './mcpRecoveryService.js';

// ==========================================
// MCP TOOL REGISTRATION & PROMPT CONTEXT
// ==========================================

async function formatMcpContent(result, serverId) {
  if (!result) return { text: 'Done (no output)', media: null, mediaList: [] };
  if (typeof result === 'string') return { text: result, media: null, mediaList: [] };
  if (Array.isArray(result.content)) {
    var out = [];
    var capturedMediaList = [];
    for (var i = 0; i < result.content.length; i++) {
      var item = result.content[i];
      if (item && typeof item.text === 'string') {
        out.push(item.text);
      } else if (item && item.type === 'image') {
        var mime = item.mimeType || 'image/png';
        var ext = mime.indexOf('jpeg') !== -1 || mime.indexOf('jpg') !== -1 ? 'jpg' : (mime.indexOf('webp') !== -1 ? 'webp' : 'png');
        var savedImg = null;
        if (item.data && typeof item.data === 'string') {
          try {
            var dataUri = item.data.startsWith('data:') ? item.data : ('data:' + mime + ';base64,' + item.data);
            savedImg = await mm.saveMediaFromDataOrUrl(null, 'mcp_' + (serverId || 'browser'), dataUri, ext);
          } catch (imgErr) {
            console.debug('[MCP] Image persistence fallback:', imgErr ? imgErr.message : imgErr);
          }
        }
        if (savedImg && savedImg.filePath) {
          capturedMediaList.push({ type: 'image', filePath: savedImg.filePath, filename: savedImg.filename, url: null });
          out.push('![MCP Screenshot](' + savedImg.filePath + ')');
        } else {
          out.push('[Image data: ' + mime + ']');
        }
      } else if (item && item.type === 'resource') {
        out.push('[Resource: ' + (item.resource && item.resource.uri ? item.resource.uri : 'unknown') + ']');
      } else {
        out.push(JSON.stringify(item));
      }
    }
    return {
      text: out.join('\n'),
      media: capturedMediaList.length > 0 ? capturedMediaList[0] : null,
      mediaList: capturedMediaList
    };
  }
  return { text: JSON.stringify(result, null, 2), media: null, mediaList: [] };
}

function createMcpHandler(client, rawToolName, serverId, safeRead) {
  var namespacedName = 'mcp__' + serverId + '__' + rawToolName;
  async function* mcpToolGenerator(args, context) {
    var tcId = (context && context.toolCallId) || undefined;
    yield {
      type: 'action',
      action: namespacedName,
      tool: namespacedName,
      toolCallId: tcId,
      message: 'Invoking MCP tool "' + rawToolName + '" on server "' + serverId + '"',
      details: 'Invoking MCP tool "' + rawToolName + '" on server "' + serverId + '"'
    };

    try {
      var result = await mr.callMcpToolWithRecovery(client, serverId, rawToolName, args, { safeRead, signal: context?.signal });
      var formattedObj = await formatMcpContent(result, serverId);
      var formatted = formattedObj.text;
      var isError = !!(result && result.isError);

      if (isError && formatted.indexOf('Could not find Chrome') !== -1) {
        formatted += '\n\nTip: CodeRun auto-detects installed Chrome, Edge, and Brave. If no Chromium browser is installed on your system, please run `npx puppeteer browsers install chrome` in a terminal to install one.';
      }

      var resultPayload = {
        type: 'tool_result',
        tool: namespacedName,
        toolCallId: tcId,
        content: formatted,
        isError: isError,
        isMcpTool: true,
        outcomeStatus: isError ? 'failed' : 'succeeded',
        success: !isError
      };
      if (formattedObj.media) {
        resultPayload.media = formattedObj.media;
      }
      if (formattedObj.mediaList && formattedObj.mediaList.length > 0) {
        resultPayload.mediaList = formattedObj.mediaList;
      }
      yield resultPayload;
    } catch (callErr) {
      var errText = callErr.message || String(callErr);
      if (errText.indexOf('Could not find Chrome') !== -1) {
        errText += '\n\nTip: CodeRun auto-detects installed Chrome, Edge, and Brave. If no Chromium browser is installed on your system, please run `npx puppeteer browsers install chrome` in a terminal to install one.';
      }
      yield {
        type: 'tool_result',
        tool: namespacedName,
        toolCallId: tcId,
        content: errText,
        unknownOutcome: callErr.unknownOutcome === true,
        isError: true,
        isMcpTool: true,
        outcomeStatus: 'failed',
        success: false
      };
    }
  }
  return mcpToolGenerator;
}

function isPotentiallyDangerousTool(toolName, description) {
  var name = String(toolName || '').toLowerCase();
  var desc = String(description || '').toLowerCase();
  var dangerousWords = [
    'delete', 'remove', 'drop', 'destroy', 'truncate',
    'execute', 'exec', 'command', 'terminal', 'shell', 'bash', 'run_command',
    'kill', 'terminate', 'shutdown', 'reboot'
  ];
  for (var w = 0; w < dangerousWords.length; w++) {
    var word = dangerousWords[w];
    if (name.indexOf(word) !== -1) return true;
    if (desc.indexOf(word) !== -1) return true;
  }
  return false;
}

export async function registerServerTools(client, serverConfig) {
  var state = mc.getMcpRuntimeState();
  var serverId = serverConfig.id || serverConfig.name;
  // Keep the previous registry usable until discovery and validation both succeed.
  state.discoveries ||= new Map();
  var owner = {};
  var managed = state.activeClients[serverId] === client;
  if (state.activeClients[serverId] && !managed) throw new Error('[MCP] Discovery superseded');
  state.discoveries.set(serverId, owner);
  var listResult = await client.listTools();
  if (state.discoveries.get(serverId) !== owner || (managed && state.activeClients[serverId] !== client)) {
    throw new Error('[MCP] Discovery superseded');
  }
  if (!Array.isArray(listResult?.tools)) throw new Error('[MCP] Invalid tool list');
  var rawTools = listResult.tools;
  var names = new Set();
  var discoveredTools = [];

  var disabledMap = {};
  var disabledArr = serverConfig.disabledTools || [];
  for (var d = 0; d < disabledArr.length; d++) {
    disabledMap[disabledArr[d]] = true;
  }

  for (var i = 0; i < rawTools.length; i++) {
    var t = rawTools[i];
    if (typeof t?.name !== 'string' || !t.name.trim() || names.has(t.name)) throw new Error('[MCP] Invalid tool name');
    names.add(t.name);
    var namespacedName = 'mcp__' + serverId + '__' + t.name;
    var inputSchema = t.inputSchema || {};
    var props = inputSchema.properties || {};
    var req = inputSchema.required || [];

    var toolDesc = '[' + (serverConfig.name || serverId) + '] ' + (t.description || '');
    var isToolDisabled = !!disabledMap[t.name];

    var isDangerous = isPotentiallyDangerousTool(t.name, t.description);
    var concurrencyMeta = isDangerous
      ? { readOnly: false, concurrency: 'serialized', workspaceAccess: 'write' }
      : tcc.classifyMcpToolConcurrency(t.name, t.description, t.annotations);
    // Discovery hints affect scheduling only. Approval is scoped to the tool and arguments.

    var descriptor = {
      name: namespacedName,
      aliases: [t.name, serverId + '_' + t.name, serverId + '__' + t.name],
      description: toolDesc,
      parameters: props,
      required: req,
      category: 'mcp',
      metadata: {
        category: 'mcp',
        mcpServer: serverId,
        dangerous: isDangerous,
        needsPermission: true,
        readOnly: concurrencyMeta.readOnly,
        researchEligible: concurrencyMeta.readOnly && t.annotations?.readOnlyHint === true && !t.annotations?.destructiveHint,
        concurrency: concurrencyMeta.concurrency,
        workspaceAccess: concurrencyMeta.workspaceAccess
      },
      handler: createMcpHandler(client, t.name, serverId, concurrencyMeta.readOnly && t.annotations?.readOnlyHint === true && !t.annotations?.destructiveHint && /^(get|read|list|search|find|describe)(_|[A-Z]|$)/.test(t.name))
    };


    discoveredTools.push({
      name: t.name,
      namespacedName: namespacedName,
      description: t.description || '',
      parameters: props,
      required: req,
      enabled: !isToolDisabled,
      descriptor: descriptor
    });
  }

  // The swap is synchronous. No request can observe an intermediate tool list.
  tr.unregisterMcpServer(serverId);
  for (var tool of discoveredTools) {
    if (tool.enabled) tr.register(tool.descriptor);
  }
  state.serverStatusMap[serverId] = {
    connected: true,
    error: null,
    tools: discoveredTools,
    toolCount: discoveredTools.length
  };

  return discoveredTools;
}

export function getMcpPromptContext() {
  var state = mc.getMcpRuntimeState();
  var lines = [];
  for (var id in state.serverStatusMap) {
    var status = state.serverStatusMap[id];
    if (status && status.connected && status.tools && status.tools.length > 0) {
      lines.push('### MCP Server: ' + id);
      if (id === 'puppeteer') {
        lines.push('Note: `mcp__puppeteer__*` runs inside an isolated headless Chromium browser separate from tabs open in the VS Code Integrated Browser (`openBrowserPage`/`readPage`).');
      }
      for (var i = 0; i < status.tools.length; i++) {
        var t = status.tools[i];
        if (t.enabled !== false) {
          lines.push('- `' + t.namespacedName + '`: ' + (t.description || t.name));
        }
      }
    }
  }
  return lines.join('\n');
}
