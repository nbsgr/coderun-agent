// extension.js (extension side)
// Main entry point for VS Code Extension Host.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as config from '../agents/config.js';
import { hasValidQwenToken, isQwenTokenExpired, setLastCookie } from '../browser/providerQwen.js';
import { disposeDictationRuntime } from '../manager/dictationManager.js';
import { purgeRetiredQwenData } from '../manager/qwenCleanup.js';

function mergeSetCookies(currentCookieStr, setCookiesArray) {
  if (!setCookiesArray || !setCookiesArray.length) return currentCookieStr;

  if (currentCookieStr && currentCookieStr.trim().startsWith('eyJ')) {
    currentCookieStr = 'token=' + currentCookieStr.trim();
  }

  var cookieMap = new Map();
  if (currentCookieStr) {
    var parts = currentCookieStr.split(';');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      var eqIdx = part.indexOf('=');
      if (eqIdx !== -1) {
        var key = part.substring(0, eqIdx).trim();
        var val = part.substring(eqIdx + 1).trim();
        if (key) cookieMap.set(key, val);
      } else if (part.startsWith('eyJ')) {
        cookieMap.set('token', part);
      }
    }
  }

  for (var j = 0; j < setCookiesArray.length; j++) {
    var setCookieStr = setCookiesArray[j];
    var mainPart = setCookieStr.split(';')[0].trim();
    var eqIdx2 = mainPart.indexOf('=');
    if (eqIdx2 !== -1) {
      var key2 = mainPart.substring(0, eqIdx2).trim();
      var val2 = mainPart.substring(eqIdx2 + 1).trim();
      if (key2) cookieMap.set(key2, val2);
    }
  }

  var newParts = [];
  function appendCookiePair(val, key) {
    newParts.push(key + '=' + val);
  }
  cookieMap.forEach(appendCookiePair);
  return newParts.join('; ');
}

globalThis.qwenMergeSetCookies = mergeSetCookies;
import { runAgent } from '../agents/agent.js';
import { runAgentLoop } from '../agents/agentLoop.js';
import * as terminalManager from '../tools/terminalManager.js';
import * as permissions from '../tools/permissions.js';
import * as executionTrace from '../execution/executionTrace.js';
import { registerAllTools } from '../tools/tools.js';
import * as subagentManager from '../agents/subagentManager.js';
import * as mediaManager from '../media/mediaManager.js';
import * as mcpManager from '../mcp/mcpManager.js';
import * as vscodeBrowserToolsManager from '../manager/vscodeBrowserToolsManager.js';
import { ensureBrowserSettingsOnInstall } from '../manager/browserSettingsSetup.js';
import * as pathSecurity from '../tools/pathSecurity.js';
import * as workspaceIntelligence from '../context/workspaceIntelligence.js';
import * as projectKnowledge from '../context/projectKnowledge.js';
import * as events from '../agents/events.js';
import { EVENT_TYPES } from '../agents/constants.js';
import { getWorkspaceFolder } from '../context/workspaceContext.js';
import { checkProviderHealth, refreshAllProviderModels } from '../manager/modelshandler.js';
import { sendCurrentSettings } from '../manager/settingshandler.js';
import { handleAgentEvent } from '../manager/chatshandler.js';
import { handleAskPermission } from '../permission-manager/permission-store.js';
import {
  handleOpenSidebarCommand,
  handleOpenPanelCommand,
  handleNewChatCommand,
  handleUndoLastEditCommand
} from './commands-manager.js';
import {
  createAgentViewProvider,
  createOrShowPanel,
  getActiveWebview,
  getAllActiveWebviews,
  broadcastToAllWebviews
} from './agentview-manager.js';

var statusBarItem = null;
var extensionContext = null;

export async function activate(context) {
  console.log('[CODERUN] Activating extension...');
  extensionContext = context;
  setLastCookie('');

  try {
    var qwenPurge = await purgeRetiredQwenData(context);
    if (!qwenPurge.skipped) {
      console.log('[CODERUN] Retired Qwen data cleanup:', JSON.stringify({
        secretsRemoved: qwenPurge.secretsRemoved,
        stateKeysCleared: qwenPurge.stateKeysCleared,
        filesRemoved: qwenPurge.filesRemoved,
        tempProfilesRemoved: qwenPurge.tempProfilesRemoved,
        pending: qwenPurge.pending,
        errors: qwenPurge.errors.length
      }));
      if (qwenPurge.errors.length) {
        console.warn('[CODERUN] Some retired Qwen data could not be removed:', qwenPurge.errors.join('; '));
      }
    }
  } catch (purgeErr) {
    console.warn('[CODERUN] Retired Qwen data cleanup failed:', purgeErr ? purgeErr.message : purgeErr);
  }

  try {
    var browserSetup = await ensureBrowserSettingsOnInstall(context);
    if (browserSetup.errors.length > 0) {
      console.warn('[CODERUN] Browser tools setup was incomplete:', browserSetup.errors.join('; '));
    }
  } catch (setupErr) {
    console.warn('[CODERUN] Browser tools setup failed:', setupErr ? setupErr.message : setupErr);
  }

  if (context.globalStorageUri) {
    try {
      executionTrace.setStoragePath(context.globalStorageUri.fsPath);
      mediaManager.setStoragePath(path.join(context.globalStorageUri.fsPath, 'media'));
    } catch (e) {
      console.warn('[CODERUN] Failed to initialize storage paths:', e ? e.message : e);
    }
  }

  globalThis.qwenOnCookieUpdate = function onCookieUpdate(newCookie) {
    if (context && newCookie) {
      config.setApiKey(context, newCookie, 'qwen').catch(function() { void 0; });
      context.globalState.update('coderun.qwenFallbackCookie', newCookie);
    }
  };

  globalThis.qwenGetActiveCookie = function getActiveCookie() {
    return (context && context.globalState && context.globalState.get('coderun.qwenFallbackCookie')) || '';
  };

  // Automatic Session Validation and Cookie Recovery for Qwen Provider
  config.getApiKey(context, 'qwen').then(function afterGetQwenKey(existingKey) {
    if (existingKey && isQwenTokenExpired(existingKey)) {
      console.log('[CODERUN] Stored Qwen token is expired at startup. Purging stale session...');
      config.deleteApiKey(context, 'qwen').catch(function() { void 0; });
      if (context && context.globalState) {
        context.globalState.update('coderun.qwenFallbackCookie', undefined);
      }
      import('../browser/providerQwen.js').then(function(pq) {
        pq.setLastCookie('');
      }).catch(function() { void 0; });
      return;
    }
    if (!hasValidQwenToken(existingKey)) {
      var candidate = (context && context.globalState && (context.globalState.get('coderun.qwenFallbackCookie') || context.globalState.get('qwen-coderun.fallbackCookie'))) || '';
      if (candidate && isQwenTokenExpired(candidate)) {
        if (context && context.globalState) {
          context.globalState.update('coderun.qwenFallbackCookie', undefined);
        }
        candidate = '';
      }
      if (!hasValidQwenToken(candidate)) {
        try {
          var appDataDir = process.env.APPDATA || '';
          var extractedPaths = [
            path.join(appDataDir, 'Code', 'User', 'globalStorage', 'qwen_extracted_cookie.txt'),
            path.join(appDataDir, 'Code - Insiders', 'User', 'globalStorage', 'qwen_extracted_cookie.txt'),
            path.join(appDataDir, 'VSCodium', 'User', 'globalStorage', 'qwen_extracted_cookie.txt')
          ];
          for (var pIdx = 0; pIdx < extractedPaths.length; pIdx++) {
            if (fs.existsSync(extractedPaths[pIdx])) {
              var fileContent = fs.readFileSync(extractedPaths[pIdx], 'utf8').trim();
              if (isQwenTokenExpired(fileContent)) {
                try { fs.unlinkSync(extractedPaths[pIdx]); } catch (_) { void 0; }
              } else if (hasValidQwenToken(fileContent)) {
                candidate = fileContent;
                break;
              }
            }
          }
        } catch (_) { void 0; }
      }
      if (hasValidQwenToken(candidate)) {
        console.log('[CODERUN] Restored authenticated Qwen session from fallback storage');
        config.setApiKey(context, candidate, 'qwen').catch(function() { void 0; });
        context.globalState.update('coderun.qwenFallbackCookie', candidate);
        import('../browser/providerQwen.js').then(function(pq) {
          pq.setLastCookie(candidate);
        }).catch(function() { void 0; });
      }
    }
  }).catch(function() { void 0; });

  registerAllTools();

  function runChildSubagent(taskPrompt, configOrModel, optionsOrWs, subHist, subCfg, onEv, onAsk, opts) {
    if (configOrModel && typeof configOrModel === 'object' && optionsOrWs && typeof optionsOrWs === 'object' && optionsOrWs.workspace !== undefined) {
      return runAgentLoop(taskPrompt, configOrModel, optionsOrWs);
    }
    return runAgent(taskPrompt, configOrModel, optionsOrWs, subHist, subCfg, onEv, onAsk, opts);
  }
  subagentManager.setAgentRunner(runChildSubagent);

  try {
    subagentManager.initializePersistence(context);
    subagentManager.configureLimits({
      maxConcurrent: config.getConfig().subagentMaxConcurrent || 10,
      maxIterations: config.getConfig().subagentMaxIterations || 20,
      maxDepth: config.getConfig().subagentMaxDepth || 1
    });
    subagentManager.configureSubagentDefaults({
      provider: config.getConfig().subagentProvider || '',
      model: config.getConfig().subagentModel || ''
    });
  } catch (limErr) {
    console.warn('[CODERUN] Failed to set initial subagent limits:', limErr ? limErr.message : limErr);
  }

  permissions.setExtensionContext(context);
  terminalManager.registerTerminalListeners(context);

  try {
    projectKnowledge.initialize(context);
  } catch (pkErr) {
    console.warn('[CODERUN] Failed to initialize project knowledge:', pkErr ? pkErr.message : pkErr);
  }

  mcpManager.initMcpManager(context).then(function onMcpInit() {
    console.log('[CODERUN] MCP Manager initialized');
  }).catch(function onMcpErr(mcpErr) {
    console.warn('[CODERUN] Failed to initialize MCP Manager:', mcpErr ? mcpErr.message : mcpErr);
  });

  try {
    pathSecurity.getCanonicalSandboxRoot();
  } catch (sbErr) {
    console.warn('[CODERUN] Failed to initialize sandbox path security:', sbErr ? sbErr.message : sbErr);
  }

  mcpManager.ensureLocalBrowserInstalled().catch(function onBrowserErr(bErr) {
    console.warn('[CODERUN] Background browser check error:', bErr ? bErr.message : bErr);
  });

  var wsFolder = getWorkspaceFolder();
  if (wsFolder) {
    workspaceIntelligence.scan(wsFolder).catch(function onScanErr(scanErr) {
      console.warn('[CODERUN] Background workspace scan error:', scanErr ? scanErr.message : scanErr);
    });
  }

  function forwardSubagentEvent(ev) {
    if (ev && (ev.sessionId || ev.agentId)) {
      broadcastToAllWebviews({
        type: 'subagent_event',
        event: ev
      });
    }
  }

  var subEventTypes = [
    EVENT_TYPES.SUBAGENT_SPAWNED,
    EVENT_TYPES.SUBAGENT_STATUS,
    EVENT_TYPES.SUBAGENT_COMPLETED,
    EVENT_TYPES.SUBAGENT_FAILED,
    EVENT_TYPES.SUBAGENT_PAUSED,
    EVENT_TYPES.SUBAGENT_RESUMED,
    EVENT_TYPES.SUBAGENT_STOPPED
  ];

  for (var si = 0; si < subEventTypes.length; si++) {
    events.on(subEventTypes[si], forwardSubagentEvent);
  }

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.text = '$(comment-discussion) CodeRun';
  statusBarItem.tooltip = 'Click to open CodeRun Agent';
  statusBarItem.command = 'coderun.openSidebar';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(vscode.commands.registerCommand('coderun.openSidebar', handleOpenSidebarCommand));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.openPanel', function onOpenPanel() {
    handleOpenPanelCommand(context, function showPanel() {
      createOrShowPanel(context, statusBarItem);
    });
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.newChat', function onNewChat() {
    handleNewChatCommand(getActiveWebview());
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.undoLastEdit', function onUndoLastEdit() {
    handleUndoLastEditCommand(getActiveWebview());
  }));

  var provider = createAgentViewProvider(context, statusBarItem);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('coderun.chatView', provider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  checkProviderHealth(null, null, context, statusBarItem);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(function onConfigChange(e) {
      if (e.affectsConfiguration('coderun')) {
        config.reloadConfig();
        var actWv = getActiveWebview();
        if (actWv) {
          sendCurrentSettings(actWv, context);
        }
        checkProviderHealth(actWv, null, context, statusBarItem);
      }
    })
  );

  var rulesWatcher = vscode.workspace.createFileSystemWatcher('**/.coderunrules');
  function onRulesChange() {
    var actWv = getActiveWebview();
    if (actWv) {
      import('../manager/ruleshandler.js').then(function onRulesHandler(rh) {
        rh.handleLoadRules({}, actWv);
      });
    }
  }
  rulesWatcher.onDidChange(onRulesChange);
  rulesWatcher.onDidCreate(onRulesChange);
  rulesWatcher.onDidDelete(onRulesChange);
  context.subscriptions.push(rulesWatcher);

  console.log('[CODERUN] Extension activated successfully');
}

export async function deactivate() {
  if (statusBarItem) statusBarItem.dispose();
  terminalManager.dispose();
  permissions.cancelAllPermissions();
  try {
    await disposeDictationRuntime();
  } catch (dictErr) {
    console.debug('[CODERUN] Error stopping dictation:', dictErr ? dictErr.message : dictErr);
  }
  try {
    await projectKnowledge.dispose();
  } catch (pkErr) {
    console.debug('[CODERUN] Error disposing project knowledge:', pkErr ? pkErr.message : pkErr);
  }
  try {
    mcpManager.stopAllServers();
  } catch (mcpErr) {
    console.debug('[CODERUN] Error stopping MCP servers:', mcpErr ? mcpErr.message : mcpErr);
  }
  try {
    await vscodeBrowserToolsManager.dispose();
  } catch (browserErr) {
    console.debug('[CODERUN] Error disposing CDP browser:', browserErr ? browserErr.message : browserErr);
  }
}
