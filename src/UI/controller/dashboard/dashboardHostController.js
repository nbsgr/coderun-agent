import * as intelligence from '../../manager/models/intelligencePage.js';
import * as mn from '../../manager/models/chatModelNotice.js';
import * as wp from '../../manager/permissions/workPicker.js';
import * as hd from '../../manager/hooks/hookDashboard.js';
// dashboardHostController.js
// Subscribes to extension host IPC messages and dispatches dashboard updates to managers.
// Pure functions, traditional function declarations only.

import * as bu from '../../manager/chats/baseUsage.js';
import * as cpick from '../../manager/permissions/composerPermissions.js';
import * as ar from '../../manager/permissions/applyPermissionReceipt.js';
import * as ad from '../../manager/chats/applyTurnDelta.js';
import * as cv from '../../manager/dashboard/conversationStore.js';
import * as ds from '../../manager/dashboard/dashboardState.js';
import * as sb from '../../manager/dashboard/sidebarThreads.js';
import * as mf from '../../manager/mcp/mcpModalForm.js';
import * as mp from '../../manager/mcp/mcpPanelManager.js';
import * as ms from '../../manager/models/modelSelector.js';
import * as rp from '../../manager/rules/rulesPanelManager.js';
import * as ps from '../../manager/settings/providerSettings.js';
import * as sv from '../../manager/subagents/dashboardSubagentsView.js';
import * as cq from '../../manager/subagents/childRequests.js';
import * as details from '../../manager/tools/toolDetailRequests.js';
import * as tr from '../../manager/tools/toolCardRenderer.js';
import * as tz from '../../manager/traces/subagentTracesView.js';
import * as tv from '../../manager/traces/tracesView.js';

// ==========================================
// DASHBOARD HOST IPC CONTROLLER
// ==========================================

var _healthUiFlushTimer = null;
// Some catalogs only return IDs. Keep explicit provider rejections through later refreshes.
var reportedModalities = new Map();

function flushHealthUiUpdates() {
  if (_healthUiFlushTimer) {
    clearTimeout(_healthUiFlushTimer);
    _healthUiFlushTimer = null;
  }
  try {
    localStorage.setItem('coderun_model_context_windows', JSON.stringify(ds.state.modelContextWindows || {}));
    localStorage.setItem('coderun_model_modalities', JSON.stringify(ds.state.modelModalities || {}));
  } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  ms.renderModelOptions();
  ps.renderSavedProviders();
}

function scheduleHealthUiFlush() {
  if (_healthUiFlushTimer) return;
  _healthUiFlushTimer = setTimeout(flushHealthUiUpdates, 75);
}

export function handleWindowMessage(event) {
  var message = event.data || {};
  if (message.type === 'intelligenceResult') return intelligence.receive(message);
  if (message.type === 'modelInputsChanged' || message.event?.type === 'inputSupport') {
    var input = message.event || message;
    if (input.model === ds.getDashboardModel() && input.provider === ds.getDashboardProvider()) intelligence.sync(true);
    return;
  }
  if (message.type === 'hookDashboardState') return hd.render(message);
  if (message.type === 'baseUsage') {
    return bu.displayBase(window._chatCtxRegistry?.[message.conversationId] || window._activeChatCtx, message);
  }
  if (['baseUsageChanged', 'mcpServersLoaded', 'rulesLoaded', 'currentSettings'].includes(message.type)) {
    bu.requestBase(window._activeChatCtx);
  }
  if (message.type === 'permissionSettled') return ar.applyPermissionReceipt(message, window._chatCtxRegistry);
  if (message.type === 'recoveredTurn') {
    var registry = window._chatCtxRegistry || null;
    var recoveredChat = (registry && registry[message.conversationId]) || null;
    if (recoveredChat) {
      ad.applyTurnDelta(recoveredChat, message, {
        renderDom: ds.state.activeConversationId === message.conversationId
      });
    } else {
      cv.applyHostTurnDeltaToStore(message.conversationId, message, null);
    }
    return;
  }
  if (message.type === 'historyRecoveryFailed') {
    if (window.webviewAlert) window.webviewAlert('Some history could not be recovered. The original journal is retained. ' + message.error);
    return;
  }
  if (message.type === "loadConversations") {
    var metaExtras = {
      subagentCounts: message.subagentCounts,
      pinnedModels: message.pinnedModels,
      decisions: message.decisions,
      storageBudget: message.storageBudget
    };
    if (typeof window.loadConversationsFromExtension === "function") {
      window.loadConversationsFromExtension(message.conversations, message.selectedModel, message.selectedProvider, metaExtras);
    } else {
      cv.loadConversationsFromExtension(message.conversations, message.selectedModel, message.selectedProvider, metaExtras);
    }
  }
  if (message.type === "singleConversationLoaded") {
    cv.handleSingleConversationLoaded(message);
  }
  if (message.type === "olderTurnsLoaded") {
    cv.handleOlderTurnsLoaded(message);
  }
  if (message.type === "newerTurnsLoaded") {
    cv.handleNewerTurnsLoaded(message);
  }
  if (message.type === "conversationSnapshotAck") cv.handleSnapshotAck(message);
  if (message.type === "conversationDeltaAck") {
    cv.handleConversationDeltaAck(message);
  }
  if (message.type === 'toolDetailsLoaded') details.receive(message);
  if (message.type === "toolOutputBlobLoaded") {
    tr.handleToolOutputBlobLoaded(message);
  }
  if (message.type === "subagentCountsLoaded") {
    if (message.counts && typeof message.counts === "object") {
      ds.state.subagentCountsBySession = ds.state.subagentCountsBySession || {};
      var subCountChanged = false;
      for (var countSid in message.counts) {
        if (Object.prototype.hasOwnProperty.call(message.counts, countSid)) {
          var countVal = Number(message.counts[countSid]) || 0;
          if (countVal > (ds.state.subagentCountsBySession[countSid] || 0)) {
            ds.state.subagentCountsBySession[countSid] = countVal;
            subCountChanged = true;
          }
        }
      }
      if (subCountChanged) {
        sb.renderSidebar();
      }
    }
  }
  if (message.type === "loadPinnedModels") {
    if (message.pinnedModels && typeof message.pinnedModels === 'object') {
      ds.state.pinnedModels = message.pinnedModels;
      try {
        localStorage.setItem("coderun_pinned_models", JSON.stringify(ds.state.pinnedModels));
      } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
      ms.renderModelOptions();
    }
  }
  if (message.type === "sttState") {
    ds.state.settings.dictationEngine = message.engine || "tinyasr";
    ds.state.sttState = {
      engine: ds.state.settings.dictationEngine,
      languages: message.languages,
      enabled: message.enabled === true,
      preload: message.preload === true,
      modelPath: message.modelPath || "",
      modelCached: Boolean(message.modelCached),
      modelLoaded: Boolean(message.modelLoaded),
      active: Boolean(message.active)
    };
    ds.state.settings.enableStt = message.enabled === true;
    ds.state.settings.preloadDictationModel = message.preload === true;
    ds.state.settings.dictationModelPath = message.modelPath || "";
    if (typeof window.setDictationEnabled === "function") {
      window.setDictationEnabled(message.enabled === true, message.engine);
    }
    ps.updateSettingsUI();
  }
  if (message.type === "workspaceFolder") {
    window.setDashboardWorkspace(message.path);
  }
  if (message.type === "conversationRemovalResult") sb.handleRemovalResult(message);
  if (message.type === "deleteConversationConfirmed") {
    sb.performDelete(message.id);
  }
  if (message.type === "clearAllConversationsConfirmed") {
    sb.performClearAll();
  }
  if (message.type === "newChat") {
    sb.createNewChat();
  }
  if (message.type === "currentSettings") {
    if (message.providerHasKeyMap) {
      ds.state.providerHasKeyMap = message.providerHasKeyMap;
    }
    if (message.providerConfigs) {
      var newConfigs = message.providerConfigs;
      if (ds.state.savedProviderConfigs) {
        for (var oldProv in ds.state.savedProviderConfigs) {
          if (!newConfigs[oldProv] && ds.state.modelsByProvider) {
            delete ds.state.modelsByProvider[oldProv];
          }
        }
      }
      ds.state.modelsByProvider = ds.state.modelsByProvider || {};
      ds.state.savedProviderConfigs = newConfigs;
      ps.renderSavedProviders();
      ds.state.models = [];
      for (var provKey in ds.state.modelsByProvider) {
        if (ds.state.modelsByProvider[provKey] && ds.state.modelsByProvider[provKey].length) {
          ds.state.models = ds.state.models.concat(ds.state.modelsByProvider[provKey]);
        }
      }
      ms.renderModelOptions();
    }
    window.applyVscodeSettings(message.settings);
    if (message.settings && message.settings.provider && (!ds.state.selectedProvider || !ds.state.modelSelectionDirty)) {
      ds.state.selectedProvider = message.settings.provider;
    }
    ps.renderSavedProviders();
    ms.renderModelOptions();
    ps.updateSettingsUI();
    intelligence.sync(true);
  }
  if (message.type === "healthStatus") {
    if (!ds.state.providerErrors) ds.state.providerErrors = {};
    if (!ds.state.modelsByProvider) ds.state.modelsByProvider = {};

    var currentProv = message.provider || "ollama";
    if (currentProv === 'bedrock') {
      ds.state.bedrockHidden = message.hiddenModels || [];
      ds.state.bedrockWarnings = message.discoveryWarnings || [];
      ds.state.bedrockExpires = message.availabilityExpires || 0;
      ds.state.modelsByProvider.bedrock = [];
    }
    ds.state.providerHealth[currentProv] = message.online && message.models ? 'Online' : 'Offline';

    if (message.online && message.models) {
      delete ds.state.providerErrors[currentProv];
      var parsedModels = [];
      ds.state.modelContextWindows = ds.state.modelContextWindows || {};
      ds.state.modelModalities = ds.state.modelModalities || {};
      for (var mi = 0; mi < message.models.length; mi++) {
        var item = message.models[mi];
        if (typeof item === 'object' && item !== null) {
          var mId = item.id || item.name || '';
          if (mId) parsedModels.push(mId);
          var ctx = item.context_window || item.context_length || item.inputTokenLimit;
          if (ctx && mId) {
            ds.state.modelContextWindows[ds.modelMetadataKey(mId, currentProv)] = ctx;
          }
          if (mId) {
            var modVal = item.modality || (item.type === 'decision' || item.type === 'embedding' ? item.type : '');
            if (!modVal) {
              if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(mId)) modVal = 'video';
              else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(mId)) modVal = 'image';
              else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(mId)) modVal = 'embedding';
              else modVal = 'chat';
            }
            var modelKey = ds.modelMetadataKey(mId, currentProv);
            ds.state.modelModalities[modelKey] = reportedModalities.get(modelKey) || modVal;
          }
        } else if (item) {
          var itemStr = String(item);
          parsedModels.push(itemStr);
          var modVal2 = 'chat';
          if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(itemStr)) modVal2 = 'video';
          else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(itemStr)) modVal2 = 'image';
          else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(itemStr)) modVal2 = 'embedding';
          var stringKey = ds.modelMetadataKey(itemStr, currentProv);
          ds.state.modelModalities[stringKey] = reportedModalities.get(stringKey) || modVal2;
        }
      }
      ds.state.modelsByProvider[currentProv] = parsedModels;

    } else {
      var errorMsg = message.error || "Unable to load models";
      ds.state.providerErrors[currentProv] = errorMsg;
      if (!ds.state.modelsByProvider[currentProv] || !ds.state.modelsByProvider[currentProv].length) {
        ds.state.modelsByProvider[currentProv] = [];
      }

      console.error("[CODERUN] Health check failed:", errorMsg, "Provider:", message.provider);
    }

    ds.state.models = [];
    for (var provKey in ds.state.modelsByProvider) {
      if (ds.state.modelsByProvider[provKey] && ds.state.modelsByProvider[provKey].length) {
        ds.state.models = ds.state.models.concat(ds.state.modelsByProvider[provKey]);
      }
    }
    if (ds.state.models.length > 0) {
      ds.state.isLoadingModels = false;
    }
    ms.updateModelStatus();
    if (currentProv === ds.getDashboardProvider()) intelligence.sync(true);
    scheduleHealthUiFlush();
  }
  if (message.type === "modelsRefreshComplete") {
    ds.state.isLoadingModels = false;
    flushHealthUiUpdates();
    ms.updateModelSelectValue();
    var selected = ds.state.selectedProvider || ds.state.provider || 'ollama';
    if (!ds.state.providerHealth[selected] || ds.state.providerHealth[selected] === 'Connecting') {
      ds.state.providerHealth[selected] = 'Offline';
    }
    ms.updateModelStatus();
  }
  if (message.type === "permissionModeState") {
    var ownerChat = window._chatCtxRegistry?.[message.conversationId];
    cpick.showPermissionMode(ownerChat, message.mode, message.locked);
    var changedMode = ownerChat?.workPicker?.dataset?.mode !== message.workMode || ownerChat?.planRevision !== message.revision || ownerChat?.planCompleted !== message.completed;
    if (ownerChat) ownerChat.planCompleted = message.completed;
    wp.render(ownerChat, message);
    if (ownerChat && changedMode) {
      if (ownerChat === window._activeChatCtx) mn.syncChatModel(ownerChat, ds.getDashboardModel(), ds.getDashboardProvider());
      else bu.requestBase(ownerChat);
    }
    return;
  }
  if (message.type === "permissionState") {
    ds.state.alwaysDecisions = message.decisions || {};
  }
  if (message.type === "agentEvent" && message.event && message.event.type === "trace_updated") {
    var evTrace = message.event.trace;
    var evSessionId = message.event.sessionId || (evTrace && evTrace.sessionId);
    if (evTrace && evSessionId) {
      var parentSessionId = (evTrace && (evTrace.parentSessionId || evTrace.rootSessionId)) || message.event.parentSessionId || message.event.rootSessionId || '';
      var isSubTrace = Boolean(
        (evTrace && evTrace.agentType === 'subagent') ||
        message.event.agentType === 'subagent' ||
        message.event.subagentId ||
        (parentSessionId && evSessionId !== parentSessionId)
      );
      var resolvedSubParentId = isSubTrace ? (parentSessionId || ds.state.activeConversationId) : '';
      if (isSubTrace && resolvedSubParentId) {
        tz.saveSubagentTraceToLocalStorage(resolvedSubParentId, evTrace);
      } else {
        tv.saveTraceToLocalStorage(evSessionId, evTrace);
      }
      var tracesContainer = document.getElementById("traces-area-container");
      if (!isSubTrace && tracesContainer && tracesContainer.style.display !== "none" && ds.state.activeConversationId === evSessionId) {
        try {
          var allSessionTraces = JSON.parse(localStorage.getItem("coderun_traces_" + evSessionId) || "[]");
          if (allSessionTraces.length > 0) {
            ds.state.activeTraceRunIndex = allSessionTraces.length - 1;
          }
        } catch (_) {
          ds.state.activeTraceRunIndex = null;
        }
        tv.renderTracesView(tracesContainer);
      }
      if (isSubTrace && resolvedSubParentId && ds.state.activeConversationId === resolvedSubParentId) {
        var subagentsContainer = document.getElementById('subagents-area-container');
        var subagentTracesContainer = document.getElementById('subagent-traces-area-container');
        if (subagentsContainer && subagentsContainer.style.display !== 'none') sv.renderSubagentsView(subagentsContainer);
        if (subagentTracesContainer && subagentTracesContainer.style.display !== 'none') tz.renderSubagentTracesView(subagentTracesContainer);
      }
    }
  }
  if (message.type === "agentEvent" && message.event && message.event.type === "request_diff") {
    var diffEv = message.event;
    var diffParentSid = diffEv.parentSessionId || diffEv.rootSessionId || ds.state.activeConversationId;
    if (diffEv.agentType === 'subagent' || diffEv.subagentId || diffEv.subagentName) {
      if (typeof window.saveSubagentDiff === 'function') {
        window.saveSubagentDiff(diffParentSid, diffEv);
      }
      var subAreaContainer = document.getElementById('subagents-area-container');
      if (subAreaContainer && subAreaContainer.style.display !== 'none' && ds.state.activeConversationId === diffParentSid) {
        sv.renderSubagentsView(subAreaContainer);
      }
    }
  }
  if (message.type === "agentEvent" && message.event && message.event.type === "stream_error") {
    var activeId = message.event.sessionId || ds.state.activeConversationId;
    var blocked = message.event.blockedModality;
    if (message.event.blockedModel && (blocked === 'decision' || blocked === 'embedding')) {
      var blockedKey = ds.modelMetadataKey(message.event.blockedModel, message.event.provider);
      reportedModalities.set(blockedKey, blocked);
      ds.state.modelModalities[blockedKey] = blocked;
      scheduleHealthUiFlush();
    }
    var rawErr = message.event.error;
    var errMsg = rawErr
      ? (typeof rawErr === "string" ? rawErr : (rawErr.message || JSON.stringify(rawErr)))
      : "An error occurred";
    if (activeId) {
      try {
        var currentTraces = JSON.parse(localStorage.getItem("coderun_traces_" + activeId) || "[]");
        if (currentTraces.length > 0) {
          var lastTrace = currentTraces[currentTraces.length - 1];
          if (lastTrace.status === "running") {
            lastTrace.status = "failed";
            lastTrace.error = errMsg;
            if (!lastTrace.finalResponse) lastTrace.finalResponse = {};
            lastTrace.finalResponse.text = "❌ " + errMsg;
            lastTrace.finalResponse.error = errMsg;
            lastTrace.completedAt = Date.now();
            lastTrace.durationMs = lastTrace.startedAt ? (lastTrace.completedAt - lastTrace.startedAt) : 0;
            localStorage.setItem("coderun_traces_" + activeId, JSON.stringify(currentTraces));
            var tc = document.getElementById("traces-area-container");
            if (tc && tc.style.display !== "none") {
              tv.renderTracesView(tc);
            }
          }
        }
      } catch (_) {
        // Intentionally ignore storage write errors
      }
    }
  }
  if (message.type === "loadedTraces") {
    if (message.sessionId && message.traces && Array.isArray(message.traces)) {
      try {
        var incomingTraces = message.traces;
        var curSavedTraces = JSON.parse(localStorage.getItem("coderun_traces_" + message.sessionId) || "[]");
        var effectiveTraces = incomingTraces;
        if (incomingTraces.length === 0 && curSavedTraces.length > 0) {
          effectiveTraces = curSavedTraces;
        } else if (incomingTraces.length > 0 && curSavedTraces.length > 0) {
          var merged = curSavedTraces.slice();
          for (var mti = 0; mti < incomingTraces.length; mti++) {
            var inT = incomingTraces[mti];
            var inIdx = -1;
            for (var cti = 0; cti < merged.length; cti++) {
              if (merged[cti].id === inT.id) {
                inIdx = cti;
                break;
              }
            }
            if (inIdx >= 0) {
              merged[inIdx] = inT;
            } else {
              merged.push(inT);
            }
          }
          effectiveTraces = merged;
        }
        localStorage.setItem("coderun_traces_" + message.sessionId, JSON.stringify(effectiveTraces));
        var tContainer = document.getElementById("traces-area-container");
        if (tContainer && tContainer.style.display !== "none" && ds.state.activeConversationId === message.sessionId) {
          tv.renderTracesView(tContainer);
        }
      } catch (_) {
        // Intentionally ignore storage write errors
      }
    }
  }
  if (message.type === 'loadedSubagents' || message.type === 'loadedSubagentTraces') {
    cq.receiveChildren(message);
    return;
  }
  if (message.type === "subagent_event" || message.type === "subagentEvent") {
    sv.handleSubagentEvent(message.event || message);
  }
  if (message.type === "agentEvent" && message.event && typeof message.event.type === "string" && message.event.type.indexOf("subagent_") === 0) {
    sv.handleSubagentEvent(message.event);
  }
  if (message.type === "rulesLoaded") {
    var globalEl = document.getElementById("rulesGlobalTextarea");
    var wsEl = document.getElementById("rulesWorkspaceTextarea");
    var wsPathEl = document.getElementById("rulesWorkspacePath");
    var globalPathEl = document.getElementById("rulesGlobalPath");
    var sources = document.getElementById('rulesWorkspacePath');
    if (sources?.parentElement) {
      var note = document.getElementById('cr-active-instructions') || document.createElement('div');
      note.id = 'cr-active-instructions';
      note.textContent = message.instructionSources?.length ? 'Active project guidance · ' + message.instructionSources.join(' · ') : '';
      note.title = note.textContent;
      sources.parentElement.after(note);
    }
    if (globalEl) {
      globalEl.value = message.globalRules || '';
      rp.updateRulesGutter("rulesGlobalTextarea", "rulesGlobalGutter");
    }
    if (wsEl) {
      wsEl.value = message.workspaceRules || '';
      rp.updateRulesGutter("rulesWorkspaceTextarea", "rulesWorkspaceGutter");
    }
    if (message.globalPath) {
      ds.state.globalRulesPath = message.globalPath;
      if (globalPathEl) {
        globalPathEl.textContent = message.globalPath;
        globalPathEl.title = message.globalPath;
      }
    }
    if (wsPathEl) {
      if (message.hasWorkspace && message.workspacePath) {
        ds.state.workspaceRulesPath = message.workspacePath;
        wsPathEl.textContent = message.workspacePath;
        wsPathEl.title = message.workspacePath;
        wsPathEl.classList.remove("disabled");
        if (wsEl) wsEl.disabled = false;
        var wsBtn = document.getElementById("saveWorkspaceRulesBtn");
        if (wsBtn) wsBtn.disabled = false;
      } else {
        wsPathEl.textContent = 'No workspace open';
        wsPathEl.title = 'Open a workspace folder to set project rules';
        wsPathEl.classList.add("disabled");
        if (wsEl) {
          wsEl.disabled = true;
          wsEl.placeholder = 'Open a workspace folder to set project rules';
        }
        var wsBtnDisabled = document.getElementById("saveWorkspaceRulesBtn");
        if (wsBtnDisabled) wsBtnDisabled.disabled = true;
      }
    }
    if (globalEl && globalEl.value) {
      rp.setRulesStatus("global", "saved");
    } else {
      rp.setRulesStatus("global", "clean");
    }
    if (wsEl && wsEl.value) {
      rp.setRulesStatus("workspace", "saved");
    } else {
      rp.setRulesStatus("workspace", "clean");
    }
  }
  if (message.type === "mcpServersLoaded") {
    ds.state.mcpServers = message.servers || [];
    if (message.builtinAgentTools) {
      ds.state.builtinAgentTools = message.builtinAgentTools;
    }
    mp.renderMcpPanel(ds.state.mcpServers, ds.state.builtinAgentTools);
    mf.closeAddMcpModal();
  }
  if (message.type === "mcpServerError") {
    var mcpErrEl = document.getElementById("mcpModalError");
    if (mcpErrEl) {
      mcpErrEl.textContent = message.error || "An error occurred while connecting to MCP server.";
      mcpErrEl.style.display = "block";
      mcpErrEl.style.color = "#f48771";
    }
  }
  if (message.type === "undoCheckpointResult") {
    if (typeof window !== "undefined" && window.updateActionsBarStatus) {
      if (message.filePath) {
        window.updateActionsBarStatus(message.filePath, message.success ? "Restored" : "Failed", message.checkpointId);
      } else {
        window.updateActionsBarStatus("", message.success ? "Restored" : "Failed", message.checkpointId);
      }
    }
  }
  if (message.type === "mediaSavedResult") {
    var allSaveBtns = document.querySelectorAll(".cr-btn-save-media");
    for (var bi = 0; bi < allSaveBtns.length; bi++) {
      var b = allSaveBtns[bi];
      var bPath = b.dataset.mediaPath || b.getAttribute("data-media-path") || "";
      if (b.dataset.saving === "true" || (message.sourcePath && bPath === message.sourcePath)) {
        b.dataset.saving = "false";
        var origHtml = b.dataset.origHtml || "📥 Save to Project";
        if (message.success) {
          b.innerHTML = "✓ Saved to " + ds.esc(message.relPath || "workspace");
          b.classList.add("cr-btn-saved");
          function createResetSavedTimer(targetBtn, defaultText) {
            setTimeout(function onResetSaved() {
              targetBtn.innerHTML = defaultText;
              targetBtn.classList.remove("cr-btn-saved");
            }, 4000);
          }
          createResetSavedTimer(b, origHtml);
        } else {
          b.innerHTML = "❌ " + ds.esc(message.error || "Failed to save");
          function createResetErrTimer(targetBtn, defaultText) {
            setTimeout(function onResetErr() {
              targetBtn.innerHTML = defaultText;
            }, 4000);
          }
          createResetErrTimer(b, origHtml);
        }
      }
    }
  }
}

export function onHostDashboardMessage(message) {
  handleWindowMessage({ data: message });
}

export function registerDashboardHostController() {
  if (typeof window === "undefined") return;
  if (typeof window.subscribeToHostMessages === "function") {
    window.subscribeToHostMessages(onHostDashboardMessage);
  } else {
    window.addEventListener("message", handleWindowMessage);
  }
}
