import * as wm from './workModes.js';
import * as selection from '../../tools/registry/selectTools.js';
import * as counter from '../../providers/countBaseTokens.js';
import * as selected from '../../repository/models/selectedModelStore.js';
import * as defaults from '../../agents/config/constants.js';
import * as cf from '../../agents/config/config.js';
import * as pb from '../../agents/prompt/promptBuilder.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as tr from '../../tools/toolRegistry.js';
import * as modes from '../../tools/permissionModes.js';
import * as terminal from '../../tools/terminalManager.js';
import * as mt from '../mcp/mcpToolsRegistry.js';
import * as te from './tokenEstimator.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as av from '../../main/agentview-manager.js';

var refreshTimer;

function refreshViews() {
  av.broadcastToAllWebviews({ type: 'baseUsageChanged' });
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshViews, 100);
}

async function selectedConfig(ctx, config) {
  var provider = selected.getSelectedProvider(ctx.context) || config.provider;
  if (ctx.message.provider && ctx.message.provider !== provider) return null;
  var compatible = /^compatible(:|$)/.test(provider);
  if (!compatible && !['openai', 'anthropic', 'gemini'].includes(provider)) return null;
  var saved = cf.getSavedProviderConfig(ctx.context, provider) || {};
  var model = ctx.message.model || selected.getSelectedModel(ctx.context) || saved.model || config.model;
  var baseUrl = saved.baseUrl || defaults.PROVIDER_DEFAULTS[provider]?.baseUrl;
  if (!baseUrl || typeof model !== 'string' || !model.trim()) return null;
  var apiType = saved.apiType || (provider === config.provider && config.apiType) || 'openai';
  var apiKey = await cf.getApiKey(ctx.context, provider);
  if (!compatible && !apiKey) return null;
  return { provider, model: model.trim(), baseUrl, apiType, apiKey };
}

export async function estimateBase(sessionId, options) {
  var messages = await pb.buildMessages('', { ...options, previewBaseOnly: true, history: [] });
  var definitions = options.enableTools === false ? [] : tr.getDefinitions({
    agentType: 'root', modelModality: 'chat', enableTts: options.enableTts
  });
  var settings = options.config || { toolLoading: 'full' };
  var config;
  if (options.host) {
    try {
      config = await selectedConfig(options.host, settings);
    } catch {
      // Use local counts while secret storage is unavailable.
    }
    var provider = options.host.message.provider || settings.provider;
    var model = options.host.message.model || settings.model;
    settings = { ...settings, ...config, provider, model,
      inputOverrides: settings.inputCapabilities?.[provider + '/' + model] };
  }
  var tools = selection.select(settings, modes.visibleTools(sessionId, definitions), '');
  var mcp = 0;
  for (var tool of tools) {
    if (tool.function.name.startsWith('mcp__')) mcp++;
  }
  if (messages[0]?.role === 'system') messages[0].content += wm.prompt(sessionId) + modes.permissionPrompt(sessionId);
  var system = te.estimatePromptTokens(messages, []);
  var total = te.estimatePromptTokens(messages, tools);
  var local = { total, system, schemas: total - system, count: tools.length, mcp };
  if (!config) return local;
  try {
    function preview() {
      if (options.preview) options.preview(local);
    }
    var measured = await counter.countBase(config, messages, tools, preview);
    if (measured) return { ...local, ...measured };
  } catch {
    // Secret storage and endpoint configuration can be unavailable during startup.
  }
  return local;
}

export async function handleBaseUsage(ctx) {
  tr.onDefinitionsChanged(scheduleRefresh);
  var id = ctx.message.conversationId;
  var config = cf.getConfig();
  var result = { type: 'baseUsage', conversationId: id, requestId: ctx.message.requestId };
  try {
    function preview(estimate) {
      wr.postWebviewMessage(ctx.webview, { ...result, estimate, pending: true }, '[USAGE]');
    }
    result.estimate = await estimateBase(id, {
      host: ctx, config, preview,
      workspace: wc.getWorkspaceFolder(), enableTts: config.enableTts, enableTools: config.enableTools,
      shellName: terminal.getShellName(id), platformName: terminal.getPlatformName(),
      mcpContext: mt.getMcpPromptContext()
    });
  } catch (error) {
    console.warn('[USAGE] Unable to estimate base prompt:', error.message);
  }
  wr.postWebviewMessage(ctx.webview, result, '[USAGE]');
}
