// subagentSettingsView.js
// Renders and persists dedicated default provider and model overrides for spawned subagents.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';
import * as ms from '../models/modelSelector.js';

// ==========================================
// SUBAGENT DEFAULT MODEL & SETTINGS PANEL
// ==========================================

export function renderSubagentSettings() {
  var provSelect = document.getElementById("subagentCfgProvider");
  var modelInput = document.getElementById("subagentModelInput");
  var maxConcurrentEl = document.getElementById("subagentCfgMaxConcurrent");
  var maxIterEl = document.getElementById("subagentCfgMaxIterations");
  var maxDepthEl = document.getElementById("subagentCfgMaxDepth");

  if (!provSelect) return;

  // Build provider options strictly from savedProviderConfigs (no unconfigured general providers)
  var configs = ds.state.savedProviderConfigs || {};
  var keys = Object.keys(configs);
  var html = '<option value="">(Inherit from Main Agent)</option>';

  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var cfg = configs[key] || {};
    var label = key;
    if (key.startsWith('compatible:')) {
      var name = key.substring(11);
      var type = cfg.apiType || 'openai';
      var typeLabel = type === 'anthropic' ? 'Anthropic' : (type === 'gemini' ? 'Gemini' : 'Compatible');
      label = name + ' (' + typeLabel + ')';
    } else {
      label = key.charAt(0).toUpperCase() + key.slice(1);
    }
    html += '<option value="' + ds.esc(key) + '">' + ds.esc(label) + '</option>';
  }
  provSelect.innerHTML = html;

  // Set current values from state
  var currentSubProv = (ds.state.settings && ds.state.settings.subagentProvider) || '';
  if (currentSubProv && !configs[currentSubProv]) {
    currentSubProv = '';
    if (ds.state.settings) ds.state.settings.subagentProvider = '';
  }
  provSelect.value = currentSubProv;

  // If subagentProvider is (Inherit from Main Agent), subagentModel must also be (Inherit from Main Agent)
  var currentSubModel = (ds.state.settings && ds.state.settings.subagentModel) || '';
  if (!currentSubProv) {
    currentSubModel = '';
    if (ds.state.settings) ds.state.settings.subagentModel = '';
  }

  if (modelInput) {
    modelInput.value = currentSubModel || '(Inherit from Main Agent)';
  }

  if (maxConcurrentEl) maxConcurrentEl.value = (ds.state.settings && ds.state.settings.subagentMaxConcurrent) || 10;
  if (maxIterEl) maxIterEl.value = (ds.state.settings && ds.state.settings.subagentMaxIterations) || 20;
  if (maxDepthEl) maxDepthEl.value = (ds.state.settings && ds.state.settings.subagentMaxDepth !== undefined) ? ds.state.settings.subagentMaxDepth : 1;

  // Update active banner and render model combobox list
  updateSubagentActiveBanner();
  renderSubagentModelOptions();
}

function updateSubagentActiveBanner() {
  var provDisplay = document.getElementById("subagentActiveProviderDisplay");
  var modelDisplay = document.getElementById("subagentActiveModelDisplay");
  if (!provDisplay || !modelDisplay) return;

  var subProv = (ds.state.settings && ds.state.settings.subagentProvider) || '';
  var subModel = (ds.state.settings && ds.state.settings.subagentModel) || '';

  if (subProv) {
    var label = subProv;
    if (subProv.startsWith('compatible:')) {
      label = subProv.substring(11);
    } else {
      label = subProv.charAt(0).toUpperCase() + subProv.slice(1);
    }
    provDisplay.textContent = label;
    provDisplay.classList.add('cr-subagent-badge-active');
  } else {
    provDisplay.textContent = '(Inherited)';
    provDisplay.classList.remove('cr-subagent-badge-active');
  }

  if (subModel && subProv) {
    modelDisplay.textContent = subModel;
    modelDisplay.classList.add('cr-subagent-badge-active');
  } else {
    modelDisplay.textContent = '(Inherited)';
    modelDisplay.classList.remove('cr-subagent-badge-active');
  }
}

export function handleSubagentProviderChange() {
  var provSelect = document.getElementById("subagentCfgProvider");
  var modelInput = document.getElementById("subagentModelInput");
  if (!provSelect) return;

  var selectedProv = provSelect.value;
  if (!ds.state.settings) ds.state.settings = {};
  ds.state.settings.subagentProvider = selectedProv;

  if (!selectedProv) {
    // (Inherit from Main Agent) -> automatically inherit model too
    ds.state.settings.subagentModel = '';
    if (modelInput) {
      modelInput.value = '(Inherit from Main Agent)';
    }
  } else {
    // Saved provider selected -> prefill with saved provider's model if available, or first available model
    var configs = ds.state.savedProviderConfigs || {};
    var savedCfg = configs[selectedProv] || {};
    var provModels = (ds.state.modelsByProvider && ds.state.modelsByProvider[selectedProv]) || [];
    var newModel = savedCfg.model || (provModels.length ? provModels[0] : '');
    ds.state.settings.subagentModel = newModel;
    if (modelInput) {
      modelInput.value = newModel || '(Inherit from Main Agent)';
    }
  }

  updateSubagentActiveBanner();
  renderSubagentModelOptions();
}

export function handleSubagentModelInputClick(e) {
  if (e) e.stopPropagation();
  var list = document.getElementById("subagentModelDropdownList");
  if (list) {
    var isHidden = list.style.display === "none";
    list.style.display = isHidden ? "block" : "none";
    if (isHidden) {
      var filterInput = document.getElementById("subagentModelFilterInput");
      if (filterInput) {
        setTimeout(focusSubagentModelFilterInput, 40, filterInput);
      }
    }
  }
}

function focusSubagentModelFilterInput(filterInput) {
  if (filterInput) filterInput.focus();
}

function handleSubagentModelFilterInput(e) {
  if (e) e.stopPropagation();
  ds.state.subagentModelSearchFilter = (e.target.value || "").trim().toLowerCase();
  renderSubagentModelOptions();
  var dropdown = document.getElementById("subagentModelDropdownList");
  if (dropdown) dropdown.style.display = "block";
  var input = document.getElementById("subagentModelFilterInput");
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

function handleSubagentModelItemClick() {
  var model = this.dataset.model || "";
  var provider = this.dataset.provider || "";

  if (!ds.state.settings) ds.state.settings = {};
  ds.state.settings.subagentModel = model;

  if (model && provider) {
    var provSelect = document.getElementById("subagentCfgProvider");
    if (provSelect && provSelect.value !== provider) {
      provSelect.value = provider;
      ds.state.settings.subagentProvider = provider;
    }
  } else if (!model) {
    // (Inherit from Main Agent)
    ds.state.settings.subagentModel = "";
    var provSelect2 = document.getElementById("subagentCfgProvider");
    if (provSelect2) {
      provSelect2.value = "";
      ds.state.settings.subagentProvider = "";
    }
  }

  var modelInput = document.getElementById("subagentModelInput");
  if (modelInput) {
    modelInput.value = model || "(Inherit from Main Agent)";
  }

  var list = document.getElementById("subagentModelDropdownList");
  if (list) list.style.display = "none";

  updateSubagentActiveBanner();
  renderSubagentModelOptions();
}

function handleSubagentGroupHeaderClick() {
  var items = this.nextElementSibling;
  if (items) {
    var isHidden = items.style.display === "none";
    items.style.display = isHidden ? "block" : "none";
    var arrow = this.querySelector(".cr-group-arrow");
    if (arrow) arrow.textContent = isHidden ? "▼" : "▶";
  }
}

function renderSubagentModelOptions() {
  var list = document.getElementById("subagentModelDropdownList");
  if (!list) return;
  list.innerHTML = "";

  // Sticky search filter input
  var searchBox = document.createElement("div");
  searchBox.className = "cr-model-search-box";
  var searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "subagentModelFilterInput";
  searchInput.className = "cr-model-search-input";
  searchInput.placeholder = "🔍 Search models...";
  searchInput.value = ds.state.subagentModelSearchFilter || "";
  searchInput.oninput = handleSubagentModelFilterInput;
  searchInput.onclick = ms.handleSearchInputClick;
  searchBox.appendChild(searchInput);
  list.appendChild(searchBox);

  var filterQuery = (ds.state.subagentModelSearchFilter || "").toLowerCase();
  var currentSubModel = (ds.state.settings && ds.state.settings.subagentModel) || "";
  var currentSubProv = (ds.state.settings && ds.state.settings.subagentProvider) || "";

  // 1. Top option: (Inherit from Main Agent)
  if (!filterQuery || "inherit from main agent".indexOf(filterQuery) !== -1) {
    var inheritItem = document.createElement("div");
    var isInheritSelected = !currentSubModel || !currentSubProv;
    inheritItem.className = "cr-combobox-item" + (isInheritSelected ? " active" : "");
    inheritItem.dataset.model = "";
    inheritItem.dataset.provider = "";
    inheritItem.onclick = handleSubagentModelItemClick;

    if (isInheritSelected) {
      var checkSpan = document.createElement("span");
      checkSpan.className = "cr-model-check";
      checkSpan.textContent = "✓";
      inheritItem.appendChild(checkSpan);
    } else {
      var spacerSpan = document.createElement("span");
      spacerSpan.className = "cr-model-check-spacer";
      inheritItem.appendChild(spacerSpan);
    }

    var nameSpan = document.createElement("span");
    nameSpan.className = "cr-model-name";
    nameSpan.style.fontStyle = "italic";
    nameSpan.textContent = "(Inherit from Main Agent)";
    inheritItem.appendChild(nameSpan);
    list.appendChild(inheritItem);
  }

  // Determine which providers to show
  var providers = [];
  if (currentSubProv) {
    providers.push(currentSubProv);
  } else {
    var savedConfigs = ds.state.savedProviderConfigs || {};
    var savedKeys = Object.keys(savedConfigs);
    var modelProviders = Object.keys(ds.state.modelsByProvider || {});
    var provSet = {};
    for (var ski = 0; ski < savedKeys.length; ski++) provSet[savedKeys[ski]] = true;
    for (var mpi = 0; mpi < modelProviders.length; mpi++) {
      if (savedConfigs[modelProviders[mpi]] || modelProviders[mpi] === ds.state.provider) {
        provSet[modelProviders[mpi]] = true;
      }
    }
    providers = Object.keys(provSet);
  }

  for (var p = 0; p < providers.length; p++) {
    var providerName = providers[p];
    var models = (ds.state.modelsByProvider && ds.state.modelsByProvider[providerName]) || [];
    var provError = (ds.state.providerErrors && ds.state.providerErrors[providerName]) || "";

    if (!models.length && !provError) continue;

    var filtered = [];
    for (var m = 0; m < models.length; m++) {
      if (!filterQuery || models[m].toLowerCase().indexOf(filterQuery) !== -1) {
        filtered.push(models[m]);
      }
    }
    if (!filtered.length && !provError) continue;

    var groupContainer = document.createElement("div");
    groupContainer.className = "cr-combobox-group";

    var header = document.createElement("div");
    header.className = "cr-combobox-group-header" + (provError && !models.length ? " has-error" : "");
    header.dataset.provider = providerName;
    var badgeText = (provError && !models.length) ? ' <span class="cr-group-error-badge">⚠️ Error</span>' : ' <span class="cr-group-count">(' + filtered.length + ')</span>';
    header.innerHTML = '<span class="cr-group-arrow">▼</span> ' + ds.esc(ms.getProviderLabel(providerName)) + badgeText;
    header.onclick = handleSubagentGroupHeaderClick;
    groupContainer.appendChild(header);

    var itemsContainer = document.createElement("div");
    itemsContainer.className = "cr-combobox-group-items";

    for (var f = 0; f < filtered.length; f++) {
      var modName = filtered[f];
      var item = document.createElement("div");
      var isSelected = currentSubModel === modName && (currentSubProv === providerName || !currentSubProv);

      item.className = "cr-combobox-item" + (isSelected ? " active" : "");
      item.dataset.model = modName;
      item.dataset.provider = providerName;
      item.onclick = handleSubagentModelItemClick;

      if (isSelected) {
        var chk = document.createElement("span");
        chk.className = "cr-model-check";
        chk.textContent = "✓";
        item.appendChild(chk);
      } else {
        var spc = document.createElement("span");
        spc.className = "cr-model-check-spacer";
        item.appendChild(spc);
      }

      var nm = document.createElement("span");
      nm.className = "cr-model-name";
      nm.textContent = modName;
      nm.title = modName;
      item.appendChild(nm);

      itemsContainer.appendChild(item);
    }

    groupContainer.appendChild(itemsContainer);
    list.appendChild(groupContainer);
  }
}

export function handleSaveSubagentSettingsClick() {
  var provSelect = document.getElementById("subagentCfgProvider");
  var maxConcurrentEl = document.getElementById("subagentCfgMaxConcurrent");
  var maxIterEl = document.getElementById("subagentCfgMaxIterations");
  var maxDepthEl = document.getElementById("subagentCfgMaxDepth");

  var newSubProv = provSelect ? provSelect.value : '';
  var newSubModel = (ds.state.settings && ds.state.settings.subagentModel) || '';
  if (!newSubProv) {
    newSubModel = '';
  }
  var parsedConcurrent = maxConcurrentEl ? parseInt(maxConcurrentEl.value, 10) : 10;
  var newMaxConcurrent = !isNaN(parsedConcurrent) ? parsedConcurrent : 10;
  var parsedIter = maxIterEl ? parseInt(maxIterEl.value, 10) : 20;
  var newMaxIter = !isNaN(parsedIter) ? parsedIter : 20;
  var parsedDepth = maxDepthEl ? parseInt(maxDepthEl.value, 10) : 1;
  var newMaxDepth = !isNaN(parsedDepth) ? parsedDepth : 1;

  // Clamp values to valid ranges
  if (newMaxConcurrent < 1) newMaxConcurrent = 1;
  if (newMaxConcurrent > 50) newMaxConcurrent = 50;
  if (newMaxIter < 1) newMaxIter = 1;
  if (newMaxIter > 100) newMaxIter = 100;
  if (newMaxDepth < 0) newMaxDepth = 0;
  if (newMaxDepth > 3) newMaxDepth = 3;

  // Update state
  if (!ds.state.settings) ds.state.settings = {};
  ds.state.settings.subagentProvider = newSubProv;
  ds.state.settings.subagentModel = newSubModel;
  ds.state.settings.subagentMaxConcurrent = newMaxConcurrent;
  ds.state.settings.subagentMaxIterations = newMaxIter;
  ds.state.settings.subagentMaxDepth = newMaxDepth;

  // Update banner immediately
  updateSubagentActiveBanner();

  // Send to VS Code backend
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "saveSettings",
      settings: {
        subagentProvider: newSubProv,
        subagentModel: newSubModel,
        subagentMaxConcurrent: newMaxConcurrent,
        subagentMaxIterations: newMaxIter,
        subagentMaxDepth: newMaxDepth
      }
    });
  }

  // Visual feedback on save button
  var button = document.getElementById("saveSubagentSettingsBtn");
  if (button) {
    button.textContent = "Saved";
    setTimeout(resetSubagentSaveButton, 1200);
  }
}

function resetSubagentSaveButton() {
  var button = document.getElementById("saveSubagentSettingsBtn");
  if (button) {
    button.textContent = "Save Subagent Settings";
  }
}
