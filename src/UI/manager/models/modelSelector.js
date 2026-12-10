// modelSelector.js
// Fetches provider model catalogs, checks backend health, manages pins, and updates badges.
// Pure functions, traditional function declarations only.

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
  var dot = document.getElementById("status-dot");
  var text = document.getElementById("status-text");
  ds.state.isOnline = true;
  if (dot) dot.className = "cr-status-dot";
  if (text) text.textContent = "Online";
  var allModels = [];
  ds.state.modelContextWindows = ds.state.modelContextWindows || {};
  if (data.models) {
    for (var i = 0; i < data.models.length; i++) {
      var mItem = data.models[i];
      var mName = typeof mItem === 'object' ? (mItem.name || mItem.id || '') : String(mItem);
      if (mName) allModels.push(mName);
      if (typeof mItem === 'object' && mName) {
        var ctx = mItem.context_window || mItem.context_length || (mItem.details && mItem.details.context_length);
        if (ctx) ds.state.modelContextWindows[mName] = ctx;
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
  var dot = document.getElementById("status-dot");
  var text = document.getElementById("status-text");
  ds.state.isLoadingModels = false;
  ds.state.isOnline = false;
  if (dot) dot.className = "cr-status-dot offline";
  if (text) text.textContent = "Offline";
  renderModelOptions();
  updateModelSelectValue();
}

function checkHealth() {
  var dot = document.getElementById("status-dot");
  var text = document.getElementById("status-text");
  if (dot) dot.className = "cr-status-dot connecting";
  if (text) text.textContent = "Connecting";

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
  if (!isForce && ds.state.isVsCode && window.VSCODE_API && ((ds.state.models && ds.state.models.length > 0) || ds.state.isLoadingModels)) {
    return;
  }
  var now = Date.now();
  if (!isForce && now - modelRefreshState.lastRefreshTime < 1500) {
    return;
  }
  modelRefreshState.lastRefreshTime = now;
  ds.state.isLoadingModels = true;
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
  var displayLabel = providerName;
  if (providerName.startsWith('compatible:')) {
    var name = providerName.substring(11);
    var saved = (ds.state.savedProviderConfigs || {})[providerName] || {};
    var type = saved.apiType || 'openai';
    var typeLabel = type === 'anthropic' ? 'Anthropic' : (type === 'gemini' ? 'Gemini' : 'Compatible');
    displayLabel = name + ' (' + typeLabel + ')';
  } else if (providerName) {
    displayLabel = providerName.charAt(0).toUpperCase() + providerName.slice(1);
  }
  return displayLabel;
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

  var mod = (ds.state.modelModalities && ds.state.modelModalities[modelName]) || '';
  if (!mod) {
    if (/(?:^|[-_])video(?:[-_]|$)|sora|kling|runway|cogvideo|luma|pika/i.test(modelName)) mod = 'video';
    else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(modelName)) mod = 'image';
    else if (/(?:^|[-_])embed(?:ding)?(?:[-_]|$)|text-similarity|bge-/i.test(modelName)) mod = 'embedding';
  }
  if (mod === 'image') {
    var badgeImg = document.createElement("span");
    badgeImg.className = "cr-model-badge cr-badge-image";
    badgeImg.textContent = "🖼️ Image";
    badgeImg.title = "Image Generation Model (uses /v1/images/generations)";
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
    badgeEmb.title = "Embedding Model";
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
      ds.state.selectedModel = "";
    }
    updateModelBadge();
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

    if (!models.length && !provError) continue;

    var filtered = [];
    for (var m = 0; m < models.length; m++) {
      if (!filterQuery || models[m].toLowerCase().indexOf(filterQuery) !== -1) {
        filtered.push(models[m]);
      }
    }
    if (!filtered.length && !provError) continue;
    totalMatches += filtered.length;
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
  updateModelBadge();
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
      modelInput.value = ds.state.isLoadingModels ? (ds.state.selectedModel || "") : "";
      modelInput.placeholder = ds.state.isLoadingModels ? "Loading models..." : "Model not available";
      modelInput.disabled = !ds.state.isLoadingModels;
    } else {
      modelInput.value = ds.state.selectedModel || "";
      modelInput.placeholder = "Select model...";
      modelInput.disabled = false;

      var curMod = (ds.state.modelModalities && ds.state.modelModalities[ds.state.selectedModel]) || '';
      if (!curMod) {
        if (/(?:^|[-_])video(?:[-_]|$)|sora|kling/i.test(ds.state.selectedModel || '')) curMod = 'video';
        else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|flux/i.test(ds.state.selectedModel || '')) curMod = 'image';
      }
      var promptTextarea = document.getElementById("promptInput");
      if (promptTextarea) {
        if (curMod === 'image') {
          promptTextarea.placeholder = "Describe the image you want to generate...";
        } else if (curMod === 'video') {
          promptTextarea.placeholder = "Describe the video you want to generate...";
        } else {
          promptTextarea.placeholder = "Ask anything...";
        }
      }
    }
  }
}

export function updateModelBadge() {
  var badge = document.getElementById("headerModelBadge");
  if (!badge) return;
  var modelName = ds.state.selectedModel || ds.state.settings.model || "No model";
  badge.textContent = modelName;
  badge.title = "";
}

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
    updateModelBadge();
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
  updateModelBadge();
  renderModelOptions();
}

function focusModelFilterInput(filterInput) {
  filterInput.focus();
  filterInput.select();
}
