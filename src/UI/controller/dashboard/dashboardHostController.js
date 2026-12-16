// dashboardHostController.js
// Subscribes to extension host IPC messages and dispatches dashboard updates to managers.
// Pure functions, traditional function declarations only.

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
import * as sh from '../../manager/subagents/subagentSessionHelpers.js';
import * as tr from '../../manager/tools/toolCardRenderer.js';
import * as tz from '../../manager/traces/subagentTracesView.js';
import * as tv from '../../manager/traces/tracesView.js';

// ==========================================
// DASHBOARD HOST IPC CONTROLLER
// ==========================================

var _healthUiFlushTimer = null;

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
  if (message.type === "conversationDeltaAck") {
    cv.handleConversationDeltaAck(message);
  }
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
    ds.state.sttState = {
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
      window.setDictationEnabled(message.enabled === true);
    }
    ps.updateSettingsUI();
  }
  if (message.type === "workspaceFolder") {
    window.setDashboardWorkspace(message.path);
  }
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
  }
  if (message.type === "healthStatus") {
    var dot = document.getElementById("status-dot");
    var text = document.getElementById("status-text");
    if (!ds.state.providerErrors) ds.state.providerErrors = {};
    if (!ds.state.modelsByProvider) ds.state.modelsByProvider = {};

    var currentProv = message.provider || "ollama";
    var isActiveProvider = (currentProv === ds.state.provider || currentProv === ds.state.selectedProvider);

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
            ds.state.modelContextWindows[mId] = ctx;
          }
          if (mId) {
            var modVal = item.modality || '';
            if (!modVal) {
              if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(mId)) modVal = 'video';
              else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(mId)) modVal = 'image';
              else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(mId)) modVal = 'embedding';
              else modVal = 'chat';
            }
            ds.state.modelModalities[mId] = modVal;
          }
        } else if (item) {
          var itemStr = String(item);
          parsedModels.push(itemStr);
          var modVal2 = 'chat';
          if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(itemStr)) modVal2 = 'video';
          else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(itemStr)) modVal2 = 'image';
          else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(itemStr)) modVal2 = 'embedding';
          ds.state.modelModalities[itemStr] = modVal2;
        }
      }
      ds.state.modelsByProvider[currentProv] = parsedModels;

      if (isActiveProvider) {
        ds.state.isOnline = true;
        if (dot) {
          dot.className = "cr-status-dot";
          dot.title = "Online";
        }
        if (text) {
          text.textContent = "Online";
          text.title = "Online";
        }
      }
    } else {
      var errorMsg = message.error || "Unable to load models";
      ds.state.providerErrors[currentProv] = errorMsg;
      if (!ds.state.modelsByProvider[currentProv] || !ds.state.modelsByProvider[currentProv].length) {
        ds.state.modelsByProvider[currentProv] = [];
      }

      if (isActiveProvider) {
        ds.state.isOnline = false;
        if (dot) {
          dot.className = "cr-status-dot offline";
          dot.title = errorMsg;
        }
        if (text) {
          text.textContent = "Offline";
          text.title = errorMsg;
        }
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
    scheduleHealthUiFlush();
  }
  if (message.type === "modelsRefreshComplete") {
    ds.state.isLoadingModels = false;
    flushHealthUiUpdates();
    ms.updateModelSelectValue();
    ms.updateModelBadge();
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
    var activeId = ds.state.activeConversationId;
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
  if (message.type === "loadedSubagents") {
    if (message.sessionId && message.subagents && Array.isArray(message.subagents)) {
      try {
        var incSubs = message.subagents;
        var curSubs = JSON.parse(sh.readDashboardSubagentStorage("coderun_subagents_" + message.sessionId) || "[]");
        var mergedSubs = curSubs.slice();
        for (var is = 0; is < incSubs.length; is++) {
          var incSub = incSubs[is];
          var fIdx = -1;
          for (var cs = 0; cs < mergedSubs.length; cs++) {
            if (
              (incSub.agentId && mergedSubs[cs].agentId === incSub.agentId) ||
              (incSub.id && mergedSubs[cs].id === incSub.id) ||
              (incSub.sessionId && mergedSubs[cs].sessionId === incSub.sessionId)
            ) {
              fIdx = cs;
              break;
            }
          }
          if (fIdx >= 0) {
            var existingDiffs = (mergedSubs[fIdx].diffs || []).slice();
            var incomingDiffs = incSub.diffs || [];
            var mergedDiffs = existingDiffs.slice();
            for (var ind = 0; ind < incomingDiffs.length; ind++) {
              var incD = incomingDiffs[ind];
              var foundDiff = false;
              for (var md = 0; md < mergedDiffs.length; md++) {
                if (mergedDiffs[md].id === incD.id) {
                  foundDiff = true;
                  if (mergedDiffs[md].status && mergedDiffs[md].status !== 'pending' && incD.status === 'pending') {
                    incD.status = mergedDiffs[md].status;
                  }
                  mergedDiffs[md] = Object.assign({}, mergedDiffs[md], incD);
                  break;
                }
              }
              if (!foundDiff) {
                mergedDiffs.push(incD);
              }
            }
            mergedSubs[fIdx] = Object.assign({}, mergedSubs[fIdx], incSub);
            if (mergedDiffs.length > 0) {
              mergedSubs[fIdx].diffs = mergedDiffs;
            }
          } else {
            mergedSubs.push(incSub);
          }
        }
        sh.writeDashboardSubagentStorage("coderun_subagents_" + message.sessionId, JSON.stringify(mergedSubs));
        var subContainer = document.getElementById("subagents-area-container");
        if (subContainer && subContainer.style.display !== "none" && ds.state.activeConversationId === message.sessionId) {
          sv.renderSubagentsView(subContainer);
        }
      } catch (loadSubErr) {
        console.debug('[DASHBOARD] Non-fatal loadedSubagents merge error:', loadSubErr ? loadSubErr.message : loadSubErr);
      }
    }
  }
  if (message.type === "loadedSubagentTraces") {
    if (message.sessionId && message.traces && Array.isArray(message.traces)) {
      try {
        var incTraces = message.traces;
        var curSubTraces = JSON.parse(sh.readDashboardSubagentStorage("coderun_subagent_traces_" + message.sessionId) || "[]");
        var mergedSubTraces = curSubTraces.slice();
        for (var st = 0; st < incTraces.length; st++) {
          var incT = incTraces[st];
          var sFound = -1;
          for (var cut = 0; cut < mergedSubTraces.length; cut++) {
            if (mergedSubTraces[cut].id === incT.id) {
              sFound = cut;
              break;
            }
          }
          if (sFound >= 0) {
            mergedSubTraces[sFound] = incT;
          } else {
            mergedSubTraces.push(incT);
          }
        }
        sh.writeDashboardSubagentStorage("coderun_subagent_traces_" + message.sessionId, JSON.stringify(mergedSubTraces));
        var subTracesContainer = document.getElementById("subagent-traces-area-container");
        if (subTracesContainer && subTracesContainer.style.display !== "none" && ds.state.activeConversationId === message.sessionId) {
          tz.renderSubagentTracesView(subTracesContainer);
        }
        var subagentsArea = document.getElementById("subagents-area-container");
        if (subagentsArea && subagentsArea.style.display !== "none" && ds.state.activeConversationId === message.sessionId) {
          sv.renderSubagentsView(subagentsArea);
        }
      } catch (loadTrErr) {
        console.debug('[DASHBOARD] Non-fatal loadedSubagentTraces merge error:', loadTrErr ? loadTrErr.message : loadTrErr);
      }
    }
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
