// modelSelector.js
// Fetches provider model catalogs, checks backend health and manages pins.
// Pure functions, traditional function declarations only.

import * as mn from './chatModelNotice.js';
import * as mc from './modelConnectionStatus.js';
import * as cs from '../dashboard/conversationStore.js';
import * as ds from '../dashboard/dashboardState.js';

// ==========================================
// MODEL SELECTOR COMBOBOX & HEALTH CHECKS
// ==========================================

var modelRefreshState = {
  lastRefreshTime: 0
};

function handleHealthCheckResponse(response) {
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

function handleHealthCheckData(data) {
  ds.state.providerHealth.ollama = 'Online';
  var allModels = [];
  ds.state.modelContextWindows = ds.state.modelContextWindows || {};
  if (data.models) {
    for (var i = 0; i < data.models.length; i++) {
      var mItem = data.models[i];
      var mName = typeof mItem === 'object' ? (mItem.name || mItem.id || '') : String(mItem);
      if (mName) allModels.push(mName);
      if (typeof mItem === 'object' && mName) {
        var ctx = mItem.context_window || mItem.context_length || (mItem.details && mItem.details.context_length);
        if (ctx) ds.state.modelContextWindows[ds.modelMetadataKey(mName, 'ollama')] = ctx;
      }
    }
  }
  ds.state.isLoadingModels = false;
  ds.state.models = allModels;
  ds.state.modelsByProvider = { ollama: allModels };
  try {
    localStorage.setItem('coderun_model_context_windows', JSON.stringify(ds.state.modelContextWindows));
  } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  renderModelOptions();
}

function handleHealthCheckError() {
  ds.state.isLoadingModels = false;
  ds.state.providerHealth.ollama = 'Offline';
  renderModelOptions();
  updateModelSelectValue();
}

export function checkHealth() {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "checkHealth" });
    return;
  }

  fetch(ds.state.baseUrl + "/api/tags")
    .then(handleHealthCheckResponse)
    .then(handleHealthCheckData)
    .catch(handleHealthCheckError);
}

export function handleRefreshModelsBtnClick() {
  loadModels(true);
}

export function loadModels(forceRefresh) {
  var isForce = forceRefresh === true;
  var expired = ds.state.modelsByProvider?.bedrock && ds.state.bedrockExpires && ds.state.bedrockExpires <= Date.now();
  if (!isForce && !expired && ds.state.isVsCode && window.VSCODE_API && ((ds.state.models && ds.state.models.length > 0) || ds.state.isLoadingModels)) {
    return;
  }
  var now = Date.now();
  if (!isForce && now - modelRefreshState.lastRefreshTime < 1500) {
    return;
  }
  modelRefreshState.lastRefreshTime = now;
  ds.state.isLoadingModels = true;
  ds.state.providerHealth[ds.state.selectedProvider || ds.state.provider || 'ollama'] = 'Connecting';
  mc.updateModelStatus();
  updateModelSelectValue();
  var list = document.getElementById("modelDropdownList");
  if (list && (!ds.state.models || !ds.state.models.length)) {
    list.innerHTML = '<div class="cr-combobox-item loading">Loading models...</div>';
  }
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "refreshAllModels", force: isForce });
    return;
  }
  checkHealth();
}

export function getProviderLabel(providerName) {
  providerName = String(providerName || '');
  if (providerName.startsWith('compatible:')) {
    var saved = (ds.state.savedProviderConfigs || {})[providerName] || {};
    return ds.formatProviderDisplayLabel(providerName, saved);
  }
  return ds.formatProviderDisplayLabel(providerName, null);
}

function isModelPinned(provider, model) {
  if (!ds.state.pinnedModels || !ds.state.pinnedModels[provider]) return false;
  var list = ds.state.pinnedModels[provider];
  for (var i = 0; i < list.length; i++) {
    if (list[i] === model) return true;
  }
  return false;
}

function handlePinClick(e) {
  if (e) e.stopPropagation();
  var provider = this.dataset.provider;
  var model = this.dataset.model;
  if (!provider || !model) return;

  if (!ds.state.pinnedModels) ds.state.pinnedModels = {};
  var list = ds.state.pinnedModels[provider] || [];
  var idx = list.indexOf(model);
  if (idx !== -1) {
    list.splice(idx, 1);
  } else {
    list.unshift(model);
  }
  ds.state.pinnedModels[provider] = list;

  try {
    localStorage.setItem("coderun_pinned_models", JSON.stringify(ds.state.pinnedModels));
  } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }

  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "savePinnedModels",
      pinnedModels: ds.state.pinnedModels
    });
  }

  renderModelOptions();
  var dropdown = document.getElementById("modelDropdownList");
  if (dropdown) dropdown.style.display = "block";
}

function handleModelFilterInput(e) {
  if (e) e.stopPropagation();
  ds.state.modelSearchFilter = (e.target.value || "").trim().toLowerCase();
  renderModelOptions();
  var dropdown = document.getElementById("modelDropdownList");
  if (dropdown) dropdown.style.display = "block";
  var input = document.getElementById("modelFilterInput");
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

export function handleSearchInputClick(e) {
  if (e) e.stopPropagation();
}

function createModelItemElement(modelName, providerName, isPinned) {
  var item = document.createElement("div");
  var activeModel = ds.state.selectedModel || ds.state.settings.model || "";
  var currentSelectedProv = ds.state.selectedProvider || ds.state.provider || ds.state.settings.provider || "ollama";
  var isSelected = activeModel === modelName && (!ds.state.selectedProvider || ds.state.selectedProvider === providerName || currentSelectedProv === providerName);

  item.className = "cr-combobox-item" + (isSelected ? " active" : "") + (isPinned ? " is-pinned" : "");
  item.dataset.model = modelName;
  item.dataset.provider = providerName;
  item.onclick = handleModelItemClick;

  if (isSelected) {
    var checkSpan = document.createElement("span");
    checkSpan.className = "cr-model-check";
    checkSpan.textContent = "✓";
    item.appendChild(checkSpan);
  } else {
    var spacerSpan = document.createElement("span");
    spacerSpan.className = "cr-model-check-spacer";
    item.appendChild(spacerSpan);
  }

  var nameSpan = document.createElement("span");
  nameSpan.className = "cr-model-name";
  nameSpan.textContent = modelName;
  nameSpan.title = modelName + (isSelected ? " (Currently selected)" : "");
  item.appendChild(nameSpan);

  var mod = (ds.state.modelModalities && ds.state.modelModalities[ds.modelMetadataKey(modelName, providerName)]) || '';
  if (!mod) {
    if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(modelName)) mod = 'video';
    else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(modelName)) mod = 'image';
    else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(modelName)) mod = 'embedding';
  }
  mod = ds.blockedChatModality(modelName, providerName) || mod;
  if (mod === 'decision') {
    var badgeDecision = document.createElement("span");
    badgeDecision.className = "cr-model-badge cr-badge-decision";
    badgeDecision.textContent = "\u2696\uFE0F Decision";
    badgeDecision.title = "Decision generation only. Select a language model for chat.";
    item.appendChild(badgeDecision);
  } else if (mod === 'image') {
    var badgeImg = document.createElement("span");
    badgeImg.className = "cr-model-badge cr-badge-image";
    badgeImg.textContent = "🖼️ Image";
    badgeImg.title = "Image Generation Model";
    item.appendChild(badgeImg);
  } else if (mod === 'video') {
    var badgeVid = document.createElement("span");
    badgeVid.className = "cr-model-badge cr-badge-video";
    badgeVid.textContent = "🎬 Video";
    badgeVid.title = "Video Generation Model (uses /v1/videos)";
    item.appendChild(badgeVid);
  } else if (mod === 'embedding') {
    var badgeEmb = document.createElement("span");
    badgeEmb.className = "cr-model-badge cr-badge-embedding";
    badgeEmb.textContent = "🔍 Embed";
    badgeEmb.title = "Embedding generation only. Select a language model for chat.";
    item.appendChild(badgeEmb);
  }

  var pinBtn = document.createElement("span");
  pinBtn.className = "cr-model-pin-btn" + (isPinned ? " pinned" : "");
  pinBtn.title = isPinned ? "Unpin model" : "Pin model to top";
  pinBtn.textContent = isPinned ? "★" : "☆";
  pinBtn.dataset.model = modelName;
  pinBtn.dataset.provider = providerName;
  pinBtn.onclick = handlePinClick;
  item.appendChild(pinBtn);

  return item;
}

function hiddenMatches(query) {
  var matches = [];
  for (var item of ds.state.bedrockHidden || []) {
    if (!query || item.id.toLowerCase().includes(query)) matches.push(item);
  }
  return matches;
}

function stopGroupClick(event) {
  event.stopPropagation();
}

function appendAccessGroups(container, matches) {
  var notices = (ds.state.bedrockWarnings || []).slice();
  var reasons = new Map();
  for (var match of matches) {
    if (match.status === 'unverified') reasons.set(match.reason, (reasons.get(match.reason) || 0) + 1);
  }
  if (reasons.size && !ds.state.modelsByProvider.bedrock?.length) {
    var summaryText = 'No verified models. ';
    for (var pair of reasons) {
      notices.push(summaryText + pair[0] + ' (' + pair[1] + ')');
      summaryText = '';
    }
    notices.push('Expand Unverified to select a model. Sending a request can use credits.');
  }
  for (var text of notices) {
    var notice = document.createElement('div');
    notice.className = 'cr-bedrock-notice';
    notice.textContent = text;
    container.appendChild(notice);
  }
  for (var status of ['unverified', 'unavailable']) {
    var group = document.createElement('details');
    var summary = document.createElement('summary');
    summary.className = 'cr-combobox-subgroup-title';
    summary.style.cursor = 'pointer';
    summary.onclick = stopGroupClick;
    group.appendChild(summary);
    var count = 0;
    for (var item of matches) {
      if (item.status !== status) continue;
      count++;
      var selectable = status === 'unverified';
      var row = document.createElement(selectable ? 'button' : 'div');
      row.className = 'cr-bedrock-model';
      if (selectable) {
        row.type = 'button';
        row.dataset.model = item.id;
        row.dataset.provider = 'bedrock';
        row.onclick = handleModelItemClick;
        row.title = 'Select without sending a request. Access has not been verified.';
      }
      row.textContent = item.id;
      var reason = document.createElement('span');
      reason.textContent = item.reason;
      row.appendChild(reason);
      group.appendChild(row);
    }
    if (count) {
      summary.textContent = (status === 'unverified' ? 'Unverified' : 'Unavailable') + ' (' + count + ')';
      container.appendChild(group);
    }
  }
}

// Populate model items inside a provider group container (called eagerly when expanded, lazily on click)
function populateGroupItemsContainer(itemsContainer, providerName, filtered, provError) {
  if (!itemsContainer || itemsContainer.dataset.populated === 'true') return;
  itemsContainer.dataset.populated = 'true';

  if (provError && (!filtered || !filtered.length)) {
    var errItem = document.createElement("div");
    errItem.className = "cr-combobox-item error";
    errItem.title = provError;
    errItem.innerHTML = '⚠️ <span class="cr-error-text">' + ds.esc(provError) + '</span>';
    itemsContainer.appendChild(errItem);
  }

  var pinnedModels = [];
  var otherModels = [];
  var list = Array.isArray(filtered) ? filtered : [];
  for (var f = 0; f < list.length; f++) {
    var modName = list[f];
    if (isModelPinned(providerName, modName)) {
      pinnedModels.push(modName);
    } else {
      otherModels.push(modName);
    }
  }

  if (pinnedModels.length > 0) {
    var pinTitle = document.createElement("div");
    pinTitle.className = "cr-combobox-subgroup-title";
    pinTitle.innerHTML = '<span>⭐ Pinned (' + pinnedModels.length + ')</span>';
    itemsContainer.appendChild(pinTitle);

    for (var pi = 0; pi < pinnedModels.length; pi++) {
      itemsContainer.appendChild(createModelItemElement(pinnedModels[pi], providerName, true));
    }
  }

  if (otherModels.length > 0) {
    if (pinnedModels.length > 0) {
      var allTitle = document.createElement("div");
      allTitle.className = "cr-combobox-subgroup-title";
      allTitle.innerHTML = '<span>📁 All Models (' + otherModels.length + ')</span>';
      itemsContainer.appendChild(allTitle);
    }
    for (var oi = 0; oi < otherModels.length; oi++) {
      itemsContainer.appendChild(createModelItemElement(otherModels[oi], providerName, false));
    }
  }
  if (providerName === 'bedrock') {
    appendAccessGroups(itemsContainer, hiddenMatches((ds.state.modelSearchFilter || '').toLowerCase()));
  }
}

export function renderModelOptions() {
  var list = document.getElementById("modelDropdownList");
  if (!list) return;
  list.innerHTML = "";

  var modelProviders = Object.keys(ds.state.modelsByProvider || {});
  var errorProviders = Object.keys(ds.state.providerErrors || {});
  var allProviderSet = {};
  for (var mpi = 0; mpi < modelProviders.length; mpi++) allProviderSet[modelProviders[mpi]] = true;
  for (var epi = 0; epi < errorProviders.length; epi++) allProviderSet[errorProviders[epi]] = true;
  var providers = Object.keys(allProviderSet);

  if (!providers.length) {
    if (ds.state.isLoadingModels) {
      list.innerHTML = '<div class="cr-combobox-item loading">Loading models...</div>';
    } else {
      list.innerHTML = '<div class="cr-combobox-item empty">No models available</div>';
    }
    mc.updateModelStatus();
    updateModelSelectValue();
    return;
  }

  // Sticky search filter input
  var searchBox = document.createElement("div");
  searchBox.className = "cr-model-search-box";
  var searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "modelFilterInput";
  searchInput.className = "cr-model-search-input";
  searchInput.placeholder = "🔍 Search models...";
  searchInput.value = ds.state.modelSearchFilter || "";
  searchInput.oninput = handleModelFilterInput;
  searchInput.onclick = handleSearchInputClick;
  searchBox.appendChild(searchInput);
  list.appendChild(searchBox);

  var filterQuery = (ds.state.modelSearchFilter || "").toLowerCase();
  var totalMatches = 0;
  var errorCount = 0;

  for (var p = 0; p < providers.length; p++) {
    var providerName = providers[p];
    var models = ds.state.modelsByProvider[providerName] || [];
    var provError = (ds.state.providerErrors && ds.state.providerErrors[providerName]) || '';

    var hidden = providerName === 'bedrock' ? hiddenMatches(filterQuery).length : 0;
    if (!models.length && !provError && !hidden) continue;

    var filtered = [];
    for (var m = 0; m < models.length; m++) {
      if (!filterQuery || models[m].toLowerCase().indexOf(filterQuery) !== -1) {
        filtered.push(models[m]);
      }
    }
    if (!filtered.length && !provError && !hidden) continue;
    totalMatches += filtered.length + hidden;
    if (provError && !models.length) errorCount++;

    var groupContainer = document.createElement("div");
    groupContainer.className = "cr-combobox-group";

    var isExpanded = filterQuery.length > 0 || !!ds.state.openProviderGroups[providerName] || ds.state.selectedProvider === providerName || ds.state.provider === providerName || (ds.state.settings && ds.state.settings.provider === providerName) || (!ds.state.selectedProvider && !ds.state.provider && providerName === 'ollama');

    var header = document.createElement("div");
    header.className = "cr-combobox-group-header" + (provError && !models.length ? " has-error" : "");
    header.dataset.provider = providerName;
    var badgeText = (provError && !models.length) ? ' <span class="cr-group-error-badge">⚠️ Error</span>' : ' <span class="cr-group-count">(' + filtered.length + ')</span>';
    header.innerHTML = '<span class="cr-group-arrow">' + (isExpanded ? "▼" : "▶") + '</span> ' + ds.esc(getProviderLabel(providerName)) + badgeText;
    header.onclick = handleGroupHeaderClick;
    groupContainer.appendChild(header);

    var itemsContainer = document.createElement("div");
    itemsContainer.className = "cr-combobox-group-items";
    itemsContainer.style.display = isExpanded ? "block" : "none";
    if (isExpanded) {
      populateGroupItemsContainer(itemsContainer, providerName, filtered, provError);
    }

    groupContainer.appendChild(itemsContainer);
    list.appendChild(groupContainer);
  }

  if (totalMatches === 0 && errorCount === 0) {
    var emptyItem = document.createElement("div");
    emptyItem.className = "cr-combobox-item empty";
    emptyItem.textContent = "No models match '" + filterQuery + "'";
    list.appendChild(emptyItem);
  }

  // Determine current model only if not yet set
  if (!ds.state.selectedModel) {
    var foundModel = "";
    var foundProvider = "";
    for (var p = 0; p < providers.length; p++) {
      if (ds.state.selectedProvider && providers[p] !== ds.state.selectedProvider) continue;
      var mList = ds.state.modelsByProvider[providers[p]];
      if (mList && mList.length) {
        foundModel = mList[0];
        foundProvider = providers[p];
        break;
      }
    }
    if (foundModel) {
      ds.state.selectedModel = foundModel;
      ds.state.selectedProvider = foundProvider;
    }
  }

  updateModelSelectValue();
  mc.updateModelStatus();
}

function handleGroupHeaderClick(e) {
  if (e) e.stopPropagation();
  var providerName = this.dataset.provider;
  var items = this.nextElementSibling;
  var arrow = this.querySelector(".cr-group-arrow");
  if (items && arrow) {
    var isHidden = items.style.display === "none";
    if (isHidden && items.dataset.populated !== 'true' && providerName) {
      var rawModels = (ds.state.modelsByProvider && ds.state.modelsByProvider[providerName]) || [];
      var errTxt = (ds.state.providerErrors && ds.state.providerErrors[providerName]) || '';
      var q = (ds.state.modelSearchFilter || '').toLowerCase();
      var matched = [];
      for (var mi = 0; mi < rawModels.length; mi++) {
        if (!q || rawModels[mi].toLowerCase().indexOf(q) !== -1) {
          matched.push(rawModels[mi]);
        }
      }
      populateGroupItemsContainer(items, providerName, matched, errTxt);
    }
    items.style.display = isHidden ? "block" : "none";
    arrow.textContent = isHidden ? "▼" : "▶";
    if (providerName) {
      ds.state.openProviderGroups = ds.state.openProviderGroups || {};
      ds.state.openProviderGroups[providerName] = isHidden;
    }
  }
}

export function updateModelSelectValue() {
  var modelInput = document.getElementById("modelInput");
  if (modelInput) {
    var hasModels = ds.state.models && ds.state.models.length > 0;
    if (!hasModels) {
      modelInput.value = ds.state.selectedModel || "";
      modelInput.placeholder = ds.state.isLoadingModels ? "Loading models..." : "Model not available";
      // Keep the provider error list accessible while offline.
      modelInput.disabled = false;
    } else {
      modelInput.value = ds.state.selectedModel || "";
      modelInput.placeholder = "Select model...";
      modelInput.disabled = false;
    }
  }
  mn.syncChatModel(window._activeChatCtx, ds.state.selectedModel);
}

export { updateModelStatus } from './modelConnectionStatus.js';

export function handleModelInputClick(e) {
  if (e) e.stopPropagation();
  var list = document.getElementById("modelDropdownList");
  if (list) {
    var isHidden = list.style.display === "none";
    list.style.display = isHidden ? "block" : "none";
    if (isHidden) {
      loadModels(false);
      var filterInput = document.getElementById("modelFilterInput");
      if (filterInput) {
        setTimeout(focusModelFilterInput, 40, filterInput);
      }
    }
  }
}

export function handleModelInputInput() {
  var modelInput = document.getElementById("modelInput");
  if (modelInput) {
    ds.state.selectedModel = modelInput.value;
    cs.saveSelectedModel();
    mc.updateModelStatus();
  }
}

export function handleDocumentClickCloseDropdown(e) {
  var list = document.getElementById("modelDropdownList");
  if (list && !e.target.closest(".cr-model-bar .cr-combobox")) {
    list.style.display = "none";
  }
  var subList = document.getElementById("subagentModelDropdownList");
  if (subList && !e.target.closest(".cr-subagent-combobox")) {
    subList.style.display = "none";
  }
}

function handleModelItemClick() {
  var model = this.dataset.model;
  var provider = this.dataset.provider;
  ds.state.selectedModel = model;
  ds.state.selectedProvider = provider;
  ds.state.modelSelectionDirty = true;
  ds.state.settings.model = model;
  window.currentModel = model;
  if (window.activeChatCtx) {
    window.activeChatCtx.model = model;
  }

  var modelInput = document.getElementById("modelInput");
  if (modelInput) modelInput.value = model;

  var cfgModelEl = document.getElementById("cfgModel");
  if (cfgModelEl && (ds.state.settings.provider === provider || (!ds.state.settings.provider && provider === 'ollama'))) {
    cfgModelEl.value = model;
  }

  var list = document.getElementById("modelDropdownList");
  if (list) list.style.display = "none";

  cs.saveSelectedModel();
  mc.updateModelStatus();
  renderModelOptions();
}

function focusModelFilterInput(filterInput) {
  filterInput.focus();
  filterInput.select();
}
