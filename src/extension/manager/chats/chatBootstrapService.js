// chatBootstrapService.js
// Initializes and pushes initial workspace, conversation, settings, MCP, TTS, and model state on webviewReady.
// Pure functions, traditional function declarations only.

import * as wc from '../../context/workspace/workspaceContext.js';
import * as pm from '../../tools/permissions.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as mm from '../../mcp/mcpManager.js';
import * as cs from '../../repository/chats/conversationStore.js';
import * as csa from '../../repository/chats/conversationStorageAdapter.js';
import * as csv from './conversationsService.js';
import * as sm from '../../repository/models/selectedModelStore.js';
import * as pms from '../../repository/models/pinnedModelsStore.js';
import * as cm from './conversationSchemaMigrator.js';
import * as jms from './jsonlMigrationService.js';
import * as jcs from '../../repository/chats/jsonlChatStore.js';
import * as rs from '../settings/readSettingsService.js';
import * as pr from '../models/providerRefreshService.js';
import * as km from '../keybindingsManager.js';
import * as sc from '../dictation/sttControlService.js';
import * as ts from '../tts/ttsControlService.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as rj from './recoverTurnJournals.js';

// ==========================================
// WEBVIEW INITIAL STATE BOOTSTRAP
// ==========================================

function onInitialModelRefreshError(err) {
  console.error('[CHAT] Failed initial model refresh on webviewReady:', err ? err.message : err);
}

async function bootstrapConversationsTask(webview, extensionContext, preferredActiveId) {
  try {
    if (extensionContext && extensionContext.globalStorageUri) {
      try {
        await rj.recoverTurnJournals(extensionContext, csv.saveConversationDeltaOnHost);
      } catch (recoveryErr) {
        console.error('[RECOVERY] Startup journal recovery failed; retaining journal:', recoveryErr ? recoveryErr.message : recoveryErr);
        wr.postWebviewMessage(webview, {
          type: 'historyRecoveryFailed',
          error: recoveryErr ? recoveryErr.message : String(recoveryErr)
        }, '[CHAT]');
      }
    }
    var idxState = extensionContext && extensionContext.globalState && typeof extensionContext.globalState.get === 'function'
      ? extensionContext.globalState.get('coderun_conversations_storage_index', null)
      : null;
    var subCounts = sb.getSubagentCountsByParent ? sb.getSubagentCountsByParent() : {};
    var selectedModel = sm.getSelectedModel(extensionContext);
    var selectedProvider = sm.getSelectedProvider(extensionContext);
    var pinnedModels = pms.getPinnedModels(extensionContext);
    var alwaysDecisions = pm.listAlwaysDecisions();
    var outboundSerialized = '[]';

    if (idxState && idxState.mode === 'file_offloaded' && extensionContext.globalStorageUri) {
      // Fast metadata index read (~20ms) + single active conversation file load
      var dirState = await csa.reconcileChatDirectoryMeta(extensionContext.globalStorageUri);
      var metas = Array.isArray(dirState && dirState.metas) ? dirState.metas : [];
      var targetActiveId = '';
      if (preferredActiveId) {
        for (var mi = 0; mi < metas.length; mi++) {
          if (metas[mi] && metas[mi].id === preferredActiveId) {
            targetActiveId = metas[mi].id;
            break;
          }
        }
      }
      if (!targetActiveId && metas.length > 0 && metas[0] && metas[0].id) {
        targetActiveId = metas[0].id;
      }

      var winOpts = csv.resolveInitialWindowOptions();
      var normalizedActive = null;
      if (targetActiveId) {
        var activeRaw = await csa.loadSingleOffloadedConversation(extensionContext, targetActiveId, Object.assign({ windowOnly: true }, winOpts));
        if (activeRaw && activeRaw.id) {
          if (activeRaw.storageFormat === jcs.JSONL_FORMAT_VERSION) {
            var fpBoot = await jcs.computeJsonlHeadFingerprint(csa.resolveChatsDir(extensionContext.globalStorageUri), targetActiveId);
            if (fpBoot) {
              csv.updateScopeSnapshotFromList(extensionContext, [{ id: targetActiveId, _fp: fpBoot }]);
            }
          } else {
            csv.updateScopeSnapshotFromList(extensionContext, [activeRaw]);
            jms.maybeScheduleLazyJsonlMigration(extensionContext, activeRaw);
          }
          if ((Number(activeRaw.schemaVersion) || 0) < cm.CURRENT_CHAT_SCHEMA_VERSION) {
            function reportMigration(migration) {
              if (migration.migrated) csv.reportSnapshotResult(webview, { ok: true, revisions: { [activeRaw.id]: migration.revision } });
            }
            cm.migrateSingleOffloadedConversationOnOpen(extensionContext, activeRaw).then(reportMigration).catch(function onBootMigErr(migErr) {
              console.debug('[CHAT SCHEMA] Background startup v4 migration skipped:', migErr ? migErr.message : migErr);
            });
          }
          var normalizedArr = csv.normalizeConversationsListForWebview(webview, extensionContext, [activeRaw], winOpts);
          normalizedActive = normalizedArr[0] || activeRaw;
        }
      }

      var outboundList = [];
      for (var oi = 0; oi < metas.length; oi++) {
        var meta = metas[oi];
        if (!meta || !meta.id) continue;
        if (normalizedActive && meta.id === normalizedActive.id) {
          outboundList.push(normalizedActive);
        } else {
          var metaTs = Number(meta.updatedAt) || 0;
          outboundList.push({
            id: meta.id,
            title: meta.title || 'New Chat',
            updatedAt: metaTs,
            createdAt: metaTs,
            preview: typeof meta.preview === 'string' ? meta.preview : 'No messages yet',
            messageCount: Number(meta.messageCount) || 0,
            schemaVersion: meta.schemaVersion || 3,
            isSummaryOnly: true
          });
        }
      }
      outboundSerialized = JSON.stringify(outboundList);
    } else {
      var stored = cs.loadStoredConversations(extensionContext);
      if (cm.needsSchemaMigration(stored) && extensionContext && extensionContext.globalStorageUri) {
        var migState = await cm.migrateStoredConversationsWithBackup(extensionContext);
        if (migState && migState.payload) {
          stored = migState.payload;
        }
      }
      var parsedList = [];
      try {
        var parsedInline = typeof stored === 'string' ? JSON.parse(stored || '[]') : stored;
        parsedList = Array.isArray(parsedInline) ? parsedInline : [];
      } catch (inlineParseErr) {
        console.warn('[CHAT] Failed parsing inline conversations during bootstrap:', inlineParseErr ? inlineParseErr.message : inlineParseErr);
      }
      var normalizedInline = csv.normalizeConversationsListForWebview(webview, extensionContext, parsedList);
      outboundSerialized = JSON.stringify(normalizedInline);
    }

    wr.postWebviewMessage(webview, {
      type: 'loadConversations',
      conversations: outboundSerialized,
      selectedModel: selectedModel,
      selectedProvider: selectedProvider,
      subagentCounts: subCounts,
      pinnedModels: pinnedModels,
      decisions: alwaysDecisions,
      storageBudget: csv.resolveInitialWindowOptions().storageBudget
    }, '[CHAT]');
    wr.postWebviewMessage(webview, { type: 'subagentCountsLoaded', counts: subCounts }, '[CHAT]');
    wr.postWebviewMessage(webview, { type: 'loadPinnedModels', pinnedModels: pinnedModels }, '[CHAT]');
    wr.postWebviewMessage(webview, {
      type: 'permissionState',
      decisions: alwaysDecisions
    }, '[CHAT]');
  } catch (e) {
    console.error('[CHAT] Failed to send initial conversation state to webview:', e ? e.message : e);
    wr.postWebviewMessage(webview, {
      type: 'loadConversations',
      conversations: '[]',
      selectedModel: sm.getSelectedModel(extensionContext),
      selectedProvider: sm.getSelectedProvider(extensionContext)
    }, '[CHAT]');
  }
}

async function bootstrapSettingsTask(webview, extensionContext) {
  try {
    await rs.sendCurrentSettings(webview, extensionContext);
  } catch (e) {
    console.error('[CHAT] Failed to send initial settings to webview:', e ? e.message : e);
  }
}

function bootstrapKeybindingsAndTtsTask(webview, extensionContext) {
  try {
    var kbPayload = km.getKeybindingsPayload(extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'keybindingsLoaded',
      bindings: kbPayload.bindings,
      prefs: kbPayload.prefs,
      defaults: kbPayload.defaults,
      defaultPrefs: kbPayload.defaultPrefs,
      catalog: kbPayload.catalog
    }, '[CHAT]');
    ts.sendTtsState(webview);
    sc.sendSttState(webview, extensionContext);
  } catch (e) {
    console.error('[CHAT] Failed to send keybindings/TTS state to webview:', e ? e.message : e);
  }
}

async function bootstrapMcpTask(webview) {
  try {
    var initialMcpServers = await mm.getServersSummary();
    var initialBuiltinTools = mm.getBuiltinAgentTools();
    wr.postWebviewMessage(webview, {
      type: 'mcpServersLoaded',
      servers: initialMcpServers,
      builtinAgentTools: initialBuiltinTools
    }, '[CHAT]');
  } catch (e) {
    console.error('[CHAT] Failed to send initial MCP data to webview:', e ? e.message : e);
  }
}

export async function initializeWebviewState(webview, extensionContext, statusBarItem, preferredActiveId) {
  var wsFolder = wc.getWorkspaceFolder();
  wr.postWebviewMessage(webview, { type: 'workspaceFolder', path: wsFolder }, '[CHAT]');

  // Launch keybindings/TTS, settings/API keys, MCP servers, and conversations in parallel so none block the UI
  bootstrapKeybindingsAndTtsTask(webview, extensionContext);
  pr.refreshAllProviderModels(webview, extensionContext, statusBarItem).catch(onInitialModelRefreshError);

  await Promise.allSettled([
    bootstrapSettingsTask(webview, extensionContext),
    bootstrapMcpTask(webview),
    bootstrapConversationsTask(webview, extensionContext, preferredActiveId)
  ]);
}
