import * as intelligence from '../manager/models/intelligence.js';
import * as mb from '../repository/settings/modelBehaviorStore.js';
import * as wm from '../manager/agent/workModes.js';
import * as hk from '../repository/hooks/hookStore.js';
import * as bedrockAccess from '../providers/bedrockAvailability.js';
import * as inputStore from '../providers/inputCapabilityStore.js';
// extension.js (extension side)
// Main entry point for VS Code Extension Host.
// Pure functions, traditional function declarations only.

import * as sd from '../manager/chats/stopAndDrainRuns.js';
import * as vscode from 'vscode';
import * as path from 'path';
import * as config from '../agents/config/config.js';
import {
  initializeDictationOnStartup,
  disposeDictationRuntime
} from '../manager/dictationManager.js';
import { cancelPendingDictation } from '../manager/dictation/dictationCoordinator.js';
import {
  offerVoiceSetup,
  sendSttState,
  unloadSttRuntime
} from '../manager/dictation/sttControlService.js';
import {
  setTtsStatusListener,
  disposeTtsRuntime
} from '../manager/ttsManager.js';
import {
  broadcastTtsStatus,
  sendTtsState
} from '../manager/tts/ttsControlService.js';
import { purgeRetiredQwenData } from '../manager/qwenCleanup.js';
import { runAgent } from '../agents/orchestration/agent.js';
import { runAgentLoop } from '../agents/orchestration/agentLoop.js';
import * as terminalManager from '../tools/terminalManager.js';
import * as permissions from '../tools/permissions.js';
import * as executionTrace from '../execution/executionTrace.js';
import { registerAllTools } from '../tools/tools.js';
import * as subagentManager from '../agents/subagents/subagentManager.js';
import * as mediaManager from '../media/mediaManager.js';
import * as mcpManager from '../mcp/mcpManager.js';
import * as vscodeBrowserToolsManager from '../manager/vscodeBrowserToolsManager.js';
import { ensureBrowserSettingsOnInstall } from '../manager/browserSettingsSetup.js';
import * as pathSecurity from '../tools/pathSecurity.js';
import * as workspaceIntelligence from '../context/workspace/workspaceIntelligence.js';
import * as projectKnowledge from '../context/knowledge/projectKnowledge.js';
import * as events from '../agents/state/events.js';
import { EVENT_TYPES } from '../agents/config/constants.js';
import { getWorkspaceFolder } from '../context/workspace/workspaceContext.js';
import { checkProviderHealth } from '../manager/models/healthService.js';
import { invalidateHealthCache } from '../manager/models/healthCache.js';
import { sendCurrentSettings } from '../manager/settings/readSettingsService.js';
import * as csv from '../manager/chats/conversationsService.js';
import * as csa from '../repository/chats/conversationStorageAdapter.js';
import {
  handleOpenSidebarCommand,
  handleOpenPanelCommand,
  handleNewChatCommand,
  handleShortcutActionCommand,
  registerShortcutActionCommands,
  handleUndoLastEditCommand
} from './commands-manager.js';
import {
  createAgentViewProvider,
  createOrShowPanel,
  getActiveWebview,
  revealChatView,
  getAllActiveWebviews,
  broadcastToAllWebviews
} from './agentview-manager.js';

var statusBarItem = null;
var registeredSubEventTypes = [];
var registeredSubEventHandler = null;
var activeExtensionContext = null;
var dictationPreloadTimer = null;

export function shouldRecheckProviderHealth(e) {
  if (!e || typeof e.affectsConfiguration !== 'function') {
    return false;
  }
  return (
    e.affectsConfiguration('coderun.provider') ||
    e.affectsConfiguration('coderun.baseUrl') ||
    e.affectsConfiguration('coderun.model') ||
    e.affectsConfiguration('coderun.apiType') ||
    e.affectsConfiguration('coderun.reasoningEffort')
  );
}

import * as editorSuggestions from '../manager/models/editorSuggestions.js';

export async function activate(context) {
  console.log('[CODERUN] Activating extension...');
  var newProfile = context.globalState?.keys?.().length === 0;
  activeExtensionContext = context;
  wm.initialize(context);
  editorSuggestions.register(context);
  mb.initialize(context);
  context.subscriptions.push(vscode.commands.registerCommand('coderun.resetModelBehavior', mb.reset));
  hk.initialize(context);
  await inputStore.initialize(context, intelligence.warn, intelligence.confirmInput);
  function refreshBedrockAccess() {
    invalidateHealthCache('bedrock');
    function failed() {
      console.warn('[BEDROCK] Could not refresh the model selector.');
    }
    checkProviderHealth(getActiveWebview(), null, context, null, { provider: 'bedrock' }).catch(failed);
  }
  bedrockAccess.initialize(context, refreshBedrockAccess);
  if (context && context.globalStorageUri) {
    csa.sweepStaleChatTempFiles(context.globalStorageUri).catch(function onSweepErr(swErr) {
      console.debug('[STORAGE] Startup temp sweep skipped:', swErr ? swErr.message : swErr);
    });
  }

  var wsFolder = getWorkspaceFolder();

  if (context.globalStorageUri) {
    try {
      executionTrace.setStoragePath(context.globalStorageUri.fsPath);
      mediaManager.setStoragePath(path.join(context.globalStorageUri.fsPath, 'media'));
    } catch (e) {
      console.warn('[CODERUN] Failed to initialize storage paths:', e ? e.message : e);
    }
  }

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
      maxDepth: config.getConfig().subagentMaxDepth !== undefined ? config.getConfig().subagentMaxDepth : 1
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
    pathSecurity.getCanonicalSandboxRoot();
  } catch (sbErr) {
    console.warn('[CODERUN] Failed to initialize sandbox path security:', sbErr ? sbErr.message : sbErr);
  }

  setTtsStatusListener(broadcastTtsStatus);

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
  registeredSubEventTypes = subEventTypes;
  registeredSubEventHandler = forwardSubagentEvent;

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.text = '$(comment-discussion) CodeRun';
  statusBarItem.tooltip = 'Click to open CodeRun Agent';
  statusBarItem.command = 'coderun.openSidebar';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(vscode.commands.registerCommand('coderun.openSidebar', function onOpenSidebar() {
    handleOpenSidebarCommand(getActiveWebview());
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.openPanel', function onOpenPanel() {
    handleOpenPanelCommand(context, function showPanel() {
      createOrShowPanel(context, statusBarItem);
    });
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.newChat', function onNewChat() {
    handleNewChatCommand(getActiveWebview(), revealChatView);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.toggleSidebar', function onToggleSidebar() {
    handleShortcutActionCommand('nav.toggleSidebar', getActiveWebview(), revealChatView);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('coderun.toggleDictation', function onToggleDictation() {
    handleShortcutActionCommand('chat.toggleDictation', getActiveWebview(), revealChatView);
  }));

  registerShortcutActionCommands(context, getActiveWebview, revealChatView);

  context.subscriptions.push(vscode.commands.registerCommand('coderun.undoLastEdit', function onUndoLastEdit() {
    handleUndoLastEditCommand(getActiveWebview());
  }));

  // Register webview provider first so UI mounts immediately without waiting on background startup tasks
  var provider = createAgentViewProvider(context, statusBarItem);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('coderun.chatView', provider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  // Run housekeeping, knowledge indexing, MCP, browser, and speech preload asynchronously in background
  purgeRetiredQwenData(context).then(function onPurgeDone(qwenPurge) {
    if (qwenPurge && !qwenPurge.skipped) {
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
  }).catch(function onPurgeErr(purgeErr) {
    console.warn('[CODERUN] Retired Qwen data cleanup failed:', purgeErr ? purgeErr.message : purgeErr);
  });

  ensureBrowserSettingsOnInstall(context).then(function onSetupDone(browserSetup) {
    if (browserSetup && browserSetup.errors && browserSetup.errors.length > 0) {
      console.warn('[CODERUN] Browser tools setup was incomplete:', browserSetup.errors.join('; '));
    }
  }).catch(function onSetupErr(setupErr) {
    console.warn('[CODERUN] Browser tools setup failed:', setupErr ? setupErr.message : setupErr);
  });

  try {
    Promise.resolve(projectKnowledge.initialize(context)).catch(function onPkErr(pkErr) {
      console.warn('[CODERUN] Failed to initialize project knowledge:', pkErr ? pkErr.message : pkErr);
    });
  } catch (pkErr) {
    console.warn('[CODERUN] Failed to initialize project knowledge:', pkErr ? pkErr.message : pkErr);
  }

  mcpManager.initMcpManager(context).then(function onMcpInit() {
    console.log('[CODERUN] MCP Manager initialized');
  }).catch(function onMcpErr(mcpErr) {
    console.warn('[CODERUN] Failed to initialize MCP Manager:', mcpErr ? mcpErr.message : mcpErr);
  });

  mcpManager.ensureLocalBrowserInstalled().catch(function onBrowserErr(bErr) {
    console.warn('[CODERUN] Background browser check error:', bErr ? bErr.message : bErr);
  });

  // Only preload speech model into RAM when both enableStt and preloadDictationModel are opted in
  if (dictationPreloadTimer) {
    clearTimeout(dictationPreloadTimer);
    dictationPreloadTimer = null;
  }
  var startupCfg = config.getConfig();
  if (newProfile && startupCfg.dictationEngine === 'tinyasr' && !startupCfg.enableStt && vscode.workspace.getConfiguration('coderun').inspect('enableStt')?.globalValue === undefined) {
    offerVoiceSetup(context).catch(reportSetupFailure);
  }
  function onSttUnloaded() {
    var latest = config.getConfig();
    if (latest.enableStt && latest.preloadDictationModel && latest.dictationEngine === 'tinyasr') {
      return initializeDictationOnStartup(context);
    }
  }
  function refreshVoiceState() {
    sendSttState(null, context);
  }
  function reportSetupFailure(error) {
    vscode.window.showErrorMessage('CodeRun voice setup failed. Retry in Settings. ' + error.message);
  }
  if (startupCfg.dictationEngine === 'tinyasr' && startupCfg.enableStt === true && startupCfg.preloadDictationModel === true) {
    dictationPreloadTimer = setTimeout(function startDeferredDictationPreload() {
      dictationPreloadTimer = null;
      initializeDictationOnStartup(context).then(function onDictationPreload(res) {
        if (res && res.loaded) {
          console.log('[CODERUN] Speech recognition model preloaded into RAM (firstInstall=' + Boolean(res.firstInstall) + ').');
          sendSttState(null, context);
        } else if (res?.reason === 'model_not_cached' && config.getConfig().enableStt && config.getConfig().dictationEngine === 'tinyasr') {
          offerVoiceSetup(context).catch(reportSetupFailure);
        } else if (res && res.skipped) {
          console.debug('[CODERUN] Speech recognition preload skipped:', res.reason);
        }
      }).catch(function onDictationPreloadErr(dErr) {
        console.warn('[CODERUN] Background speech model setup skipped:', dErr ? dErr.message : dErr);
      });
    }, 0);
  }

  if (wsFolder) {
    workspaceIntelligence.scan(wsFolder).catch(function onScanErr(scanErr) {
      console.warn('[CODERUN] Background workspace scan error:', scanErr ? scanErr.message : scanErr);
    });
  }

  checkProviderHealth(null, null, context, statusBarItem);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(function onConfigChange(e) {
      if (e.affectsConfiguration('coderun')) {
        config.invalidateCache();
        var actWv = getActiveWebview();
        var allWvs = getAllActiveWebviews();
        for (var wi = 0; wi < allWvs.length; wi++) {
          sendCurrentSettings(allWvs[wi], context);
        }
        if (shouldRecheckProviderHealth(e)) {
          invalidateHealthCache();
          checkProviderHealth(actWv, null, context, statusBarItem, { force: true });
        }
        if (e.affectsConfiguration('coderun.dictationEngine') || e.affectsConfiguration('coderun.enableStt') || e.affectsConfiguration('coderun.dictationModelPath') || e.affectsConfiguration('coderun.preloadDictationModel')) {
          var latestSttCfg = config.getConfig();
          if (latestSttCfg.enableStt !== true || e.affectsConfiguration('coderun.dictationEngine')) {
            cancelPendingDictation();
            if (dictationPreloadTimer) {
              clearTimeout(dictationPreloadTimer);
              dictationPreloadTimer = null;
            }
            unloadSttRuntime().then(onSttUnloaded).then(refreshVoiceState).catch(reportSetupFailure);
          } else {
            sendSttState(null, context);
            if (latestSttCfg.preloadDictationModel === true) {
              initializeDictationOnStartup(context).then(function onDictationReloaded() {
                sendSttState(null, context);
              }).catch(function onDictationReloadErr(dErr) {
                console.warn('[CODERUN] Speech model reload skipped:', dErr ? dErr.message : dErr);
              });
            }
          }
        }
        if (e.affectsConfiguration('coderun.enableTts') || e.affectsConfiguration('coderun.ttsRate') || e.affectsConfiguration('coderun.ttsVoice')) {
          sendTtsState(null);
        }
      }
    })
  );

  var rulesWatcher = vscode.workspace.createFileSystemWatcher('**/.coderunrules');
  function onRulesChange() {
    var allWvs = getAllActiveWebviews();
    if (allWvs && allWvs.length) {
      import('../controller/rules/rulesController.js').then(function onRulesHandler(rh) {
        for (var ri = 0; ri < allWvs.length; ri++) {
          rh.handleLoadRules({}, allWvs[ri]);
        }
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
  cancelPendingDictation();
  await mb.flush();
  if (dictationPreloadTimer) {
    clearTimeout(dictationPreloadTimer);
    dictationPreloadTimer = null;
  }
  try {
    await sd.stopAndDrainRuns();
  } catch (drainError) {
    console.error('[CODERUN] Shutdown writer failures', drainError.errors || drainError);
  }
  await inputStore.flush();
  // Flush pending conversations even if a different session failed its durable commit.
  try {
    await csv.flushDirtyConversations(activeExtensionContext);
  } catch (flushErr) {
    console.warn('[CODERUN] Dirty conversation deactivate flush failed:', flushErr ? flushErr.message : flushErr);
  }
  if (registeredSubEventHandler && registeredSubEventTypes.length) {
    for (var sei = 0; sei < registeredSubEventTypes.length; sei++) {
      events.off(registeredSubEventTypes[sei], registeredSubEventHandler);
    }
    registeredSubEventTypes = [];
    registeredSubEventHandler = null;
  }
  if (statusBarItem) statusBarItem.dispose();
  terminalManager.dispose();
  permissions.cancelAllPermissions();
  try {
    await disposeDictationRuntime();
  } catch (dictErr) {
    console.debug('[CODERUN] Error stopping dictation:', dictErr ? dictErr.message : dictErr);
  }
  try {
    await disposeTtsRuntime();
  } catch (ttsErr) {
    console.debug('[CODERUN] Error stopping TTS:', ttsErr ? ttsErr.message : ttsErr);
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
