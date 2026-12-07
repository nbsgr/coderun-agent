// mcpPanelManager.js
// Renders MCP server cards, built-in tool toggles, and global function-calling toggle.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';
import * as mf from './mcpModalForm.js';

// ==========================================
// MCP SERVERS & BUILT-IN TOOLS PANEL
// ==========================================

export function handleGlobalToolsToggleChange() {
  var isEnabled = this.checked;
  if (!ds.state.settings) ds.state.settings = {};
  ds.state.settings.enableTools = isEnabled;
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "saveSettings",
      settings: { enableTools: isEnabled }
    });
  }
}

function handleToggleMcpServer(serverId, enabled) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "toggleMcpServer",
      serverId: serverId,
      enabled: enabled
    });
  }
}

function handleRemoveMcpServer(serverId) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "removeMcpServer",
      serverId: serverId
    });
  }
}

function handleRefreshMcpServer(serverId) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "refreshMcpServer",
      serverId: serverId
    });
  }
}

function handleToggleMcpTool(serverId, toolName, enabled) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "toggleMcpTool",
      serverId: serverId,
      toolName: toolName,
      enabled: enabled
    });
  }
}

function handleToggleBuiltinTool(toolName, enabled) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "toggleBuiltinTool",
      toolName: toolName,
      enabled: enabled
    });
  }
}

function handleToggleAllBuiltinTools(enabled) {
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "toggleAllBuiltinTools",
      enabled: enabled
    });
  }
}

export function renderMcpPanel(servers, builtinTools) {
  var container = document.getElementById("mcpServerList");
  if (!container) return;

  var sList = Array.isArray(servers) ? servers : (ds.state.mcpServers || []);
  var bTools = Array.isArray(builtinTools) ? builtinTools : (ds.state.builtinAgentTools || []);

  var html = "";

  // ── 1. Core Agent Built-in Tools Card ──────────────────────────────
  if (bTools.length > 0) {
    var bActiveCount = 0;
    for (var bi = 0; bi < bTools.length; bi++) {
      if (bTools[bi].enabled !== false) bActiveCount++;
    }

    var catIcons = {
      filesystem: '📁',
      search: '🔍',
      terminal: '💻',
      planning: '📋',
      utility: '⚡',
      database: '🗄️'
    };
    var catLabels = {
      filesystem: 'Filesystem Tools',
      search: 'Search & Code Intelligence',
      terminal: 'Terminal & Command Execution',
      planning: 'Plan & Checklist Management',
      utility: 'Utilities & Network',
      database: 'Database Queries'
    };

    var catMap = {};
    for (var ti = 0; ti < bTools.length; ti++) {
      var bt = bTools[ti];
      var cat = bt.category || 'utility';
      if (!catMap[cat]) catMap[cat] = [];
      catMap[cat].push(bt);
    }

    var isOpen = ds.state.builtinToolsOpen === true;
    var openAttr = isOpen ? "open" : "";

    html += '<div class="cr-builtin-tools-card">' +
      '<details class="cr-builtin-tools-dropdown" id="crBuiltinToolsDropdown" ' + openAttr + '>' +
        '<summary class="cr-builtin-tools-summary">' +
          '<div class="cr-builtin-card-title-group">' +
            '<svg class="cr-builtin-card-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e6edf3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>' +
            '</svg>' +
            '<strong class="cr-builtin-card-title">Core Agent Built-in Tools</strong>' +
          '</div>' +
          '<div class="cr-builtin-card-right-group">' +
            '<span class="cr-builtin-counter-badge">' + bActiveCount + '/' + bTools.length + ' active</span>' +
            '<svg class="cr-builtin-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>' +
          '</div>' +
        '</summary>' +
        '<div class="cr-builtin-dropdown-body">' +
          '<div class="cr-builtin-controls-bar">' +
            '<div class="cr-builtin-search-wrap">' +
              '<svg class="cr-builtin-search-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>' +
              '<input type="text" id="crBuiltinToolsSearch" class="cr-builtin-search-input" placeholder="Search built-in tools...">' +
            '</div>' +
            '<div class="cr-builtin-bulk-btns">' +
              '<button type="button" class="cr-mini-text-btn cr-builtin-bulk-btn" data-action="enable-all">Enable All</button>' +
              '<button type="button" class="cr-mini-text-btn cr-builtin-bulk-btn" data-action="disable-all">Disable All</button>' +
            '</div>' +
          '</div>';

    for (var catKey in catMap) {
      var cList = catMap[catKey];
      var cActiveCount = 0;
      for (var ci = 0; ci < cList.length; ci++) {
        if (cList[ci].enabled !== false) cActiveCount++;
      }
      var icon = catIcons[catKey] || '🔧';
      var label = catLabels[catKey] || catKey.toUpperCase();

      html += '<details class="cr-builtin-category-group" data-cat="' + ds.esc(catKey) + '" open>' +
        '<summary class="cr-builtin-category-summary">' +
          '<div class="cr-builtin-category-left">' +
            '<span class="cr-builtin-category-icon">' + icon + '</span>' +
            '<strong class="cr-builtin-category-name">' + ds.esc(label) + '</strong>' +
            '<span class="cr-builtin-category-count">(' + cActiveCount + '/' + cList.length + ' active)</span>' +
          '</div>' +
          '<svg class="cr-builtin-category-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>' +
        '</summary>' +
        '<div class="cr-builtin-category-tools">';

      for (var cj = 0; cj < cList.length; cj++) {
        var tObj = cList[cj];
        var isActive = tObj.enabled !== false;
        var checkedAttr = isActive ? "checked" : "";
        var permText = tObj.dangerous ? "ASK PERMISSION" : "SAFE";

        html += '<div class="cr-builtin-tool-row' + (isActive ? ' active-tool' : ' disabled-tool') + '" data-tool-name="' + ds.esc(tObj.name) + '" data-tool-desc="' + ds.esc(tObj.description || '') + '">' +
          '<div class="cr-builtin-tool-header-row">' +
            '<div class="cr-builtin-tool-left">' +
              '<label class="cr-switch sm">' +
                '<input type="checkbox" class="cr-builtin-tool-toggle cr-switch-input" data-tool="' + ds.esc(tObj.name) + '" ' + checkedAttr + '>' +
                '<span class="cr-switch-slider"></span>' +
              '</label>' +
              '<span class="cr-builtin-tool-name">' + ds.esc(tObj.name) + '</span>' +
            '</div>' +
            '<div class="cr-builtin-tool-badges">' +
              '<span class="cr-builtin-perm-tag ' + (tObj.dangerous ? 'dangerous' : 'safe') + '">' + ds.esc(permText) + '</span>' +
              '<span class="cr-mcp-tool-status ' + (isActive ? 'active' : 'inactive') + '">' +
                (isActive ? 'Active' : 'Disabled') +
              '</span>' +
            '</div>' +
          '</div>' +
          '<div class="cr-builtin-tool-desc">' + ds.esc(tObj.description || "Core agent tool.") + '</div>' +
        '</div>';
      }

      html += '</div></details>';
    }

    html += '<div id="crBuiltinNoMatch" class="cr-builtin-no-match" style="display:none;">No matching tools found.</div>';
    html += '</div></details></div>';
  }

  // ── 2. MCP SERVERS Header Row with Search ───────────────────────────
  html += '<div class="cr-mcp-servers-header-row">' +
    '<div class="cr-mcp-servers-title">MCP SERVERS</div>' +
    '<div class="cr-mcp-search-wrap">' +
      '<svg class="cr-mcp-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>' +
      '<input type="text" id="crMcpServerSearch" class="cr-mcp-search-input" placeholder="Search servers...">' +
    '</div>' +
  '</div>';

  if (sList.length === 0) {
    html += '<div class="cr-mcp-empty">No MCP servers added yet. Click "+ Add MCP" to connect custom tools.</div>';
  } else {
    for (var i = 0; i < sList.length; i++) {
      var s = sList[i];
      var isBuiltin = !!s.builtin;
      var isConnected = !!s.connected;
      var isEnabled = s.enabled !== false;
      var statusDotClass = !isEnabled ? "disabled" : (isConnected ? "connected" : (s.connecting ? "connecting" : "error"));
      var transportLabel = (s.transport || "stdio").toUpperCase();
      var isChecked = isEnabled ? "checked" : "";
      var detailLine = s.transport === "sse" ? (s.url || "") : ((s.command || "") + " " + ((s.args || []).join(" ")));
      if (detailLine.indexOf("fetchServer.cjs") !== -1) {
        detailLine = "node ./src/mcp/builtinServers/fetchServer.cjs";
      }
      var permBadge = s.alwaysAllow ? "ALWAYS ALLOWED" : "ASK PERMISSION";
      var typeBadge = isBuiltin ? '<span class="cr-mcp-badge-builtin cr-mcp-badge-free">Built-in</span>' : '<span class="cr-mcp-badge-local">CUSTOM</span>';

      html += '<div class="cr-mcp-card' + (!isEnabled ? ' disabled-server' : '') + '" data-server-id="' + ds.esc(s.id) + '" data-server-name="' + ds.esc(s.name || s.id) + '" data-server-desc="' + ds.esc(s.description || '') + '" data-server-cmd="' + ds.esc(detailLine) + '">' +
        '<div class="cr-mcp-card-top-row">' +
          '<div class="cr-mcp-card-left-group">' +
            '<span class="cr-mcp-status-dot ' + statusDotClass + '" title="' + (isEnabled ? (isConnected ? 'Connected' : 'Connecting/Error') : 'Disabled') + '"></span>' +
            '<strong class="cr-mcp-card-name">' + ds.esc(s.name || s.id) + '</strong>' +
            typeBadge +
          '</div>' +
          '<div class="cr-mcp-card-right-group">' +
            '<label class="cr-switch sm" title="Enable or disable ' + ds.esc(s.name || s.id) + '">' +
              '<input type="checkbox" class="cr-mcp-toggle cr-switch-input" data-server="' + ds.esc(s.id) + '" ' + isChecked + '>' +
              '<span class="cr-switch-slider"></span>' +
            '</label>' +
            '<span class="cr-mcp-toggle-status-text">' + (isEnabled ? 'Enabled' : 'Disabled') + '</span>' +
            '<div class="cr-mcp-dots-menu-wrap">' +
              '<button type="button" class="cr-mcp-dots-btn" data-server="' + ds.esc(s.id) + '" title="Server actions">⋮</button>' +
              '<div class="cr-mcp-dropdown-menu" id="mcpMenu_' + ds.esc(s.id) + '" style="display:none;">' +
                '<button type="button" class="cr-mcp-menu-item cr-mcp-edit-btn" data-server="' + ds.esc(s.id) + '">✏️ Edit Server</button>' +
                '<button type="button" class="cr-mcp-menu-item cr-mcp-refresh-btn" data-server="' + ds.esc(s.id) + '">↻ Reconnect & Refresh</button>';

      if (!isBuiltin) {
        html += '<button type="button" class="cr-mcp-menu-item cr-mcp-delete-btn" data-server="' + ds.esc(s.id) + '">🗑️ Remove Server</button>';
      }

      html += '</div>' +
            '</div>' +
          '</div>' +
        '</div>';

      html += '<div class="cr-mcp-tags-row">' +
        '<span class="cr-mcp-pill-stdio">' + ds.esc(transportLabel) + '</span>' +
        '<span class="cr-mcp-pill-perm">' + ds.esc(permBadge) + '</span>' +
      '</div>';

      if (s.description) {
        html += '<div class="cr-mcp-card-desc">' + ds.esc(s.description) + '</div>';
      }

      html += '<div class="cr-mcp-cmd-box">' +
        '<code class="cr-mcp-cmd-code">' + ds.esc(detailLine) + '</code>' +
        '<button type="button" class="cr-mcp-copy-btn" data-copy="' + ds.esc(detailLine) + '" title="Copy command">' +
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>' +
        '</button>' +
      '</div>';

      if (s.error) {
        html += '<div class="cr-mcp-card-error"><strong>Error:</strong> ' + ds.esc(s.error) + '</div>';
      }

      var tools = s.tools || [];
      if (tools.length > 0) {
        var activeCount = 0;
        for (var ac = 0; ac < tools.length; ac++) {
          if (tools[ac].enabled !== false) activeCount++;
        }
        html += '<details class="cr-mcp-tools-details">' +
          '<summary class="cr-mcp-tools-summary">' +
            '<span class="cr-mcp-tools-caret">▶</span>' +
            '<span>Tools (' + activeCount + '/' + tools.length + ' active)</span>' +
          '</summary>' +
          '<div class="cr-mcp-tools-list">';
        for (var t = 0; t < tools.length; t++) {
          var toolItem = tools[t];
          var isToolActive = toolItem.enabled !== false;
          var toolChecked = isToolActive ? "checked" : "";
          html += '<div class="cr-mcp-tool-item' + (isToolActive ? '' : ' disabled-tool') + '">' +
            '<div class="cr-mcp-tool-top-row">' +
              '<label class="cr-mcp-tool-check-label">' +
                '<input type="checkbox" class="cr-mcp-tool-toggle" data-server="' + ds.esc(s.id) + '" data-tool="' + ds.esc(toolItem.name) + '" ' + toolChecked + '> ' +
                '<strong class="cr-mcp-tool-name">' + ds.esc(toolItem.name) + '</strong>' +
              '</label>' +
              '<span class="cr-mcp-tool-status ' + (isToolActive ? 'active' : 'inactive') + '">' +
                (isToolActive ? 'Active' : 'Disabled') +
              '</span>' +
            '</div>' +
            '<div class="cr-mcp-tool-desc">' + ds.esc(toolItem.description || "No description provided.") + '</div>' +
          '</div>';
        }
        html += '</div></details>';
      }

      html += '</div>';
    }
  }

  container.innerHTML = html;

  function onBuiltinToolToggleChange() {
    var tName = this.getAttribute("data-tool");
    handleToggleBuiltinTool(tName, this.checked);
  }

  function onToggleChange() {
    var sId = this.getAttribute("data-server");
    handleToggleMcpServer(sId, this.checked);
  }

  function onEditClick(e) {
    if (e) e.stopPropagation();
    var sId = this.getAttribute("data-server");
    var menu = document.getElementById("mcpMenu_" + sId);
    if (menu) menu.style.display = "none";
    var sObj = null;
    for (var si = 0; si < sList.length; si++) {
      if (sList[si].id === sId) {
        sObj = sList[si];
        break;
      }
    }
    if (sObj) mf.openEditMcpModal(sObj);
  }

  function onDeleteClick(e) {
    if (e) e.stopPropagation();
    var sId = this.getAttribute("data-server");
    var menu = document.getElementById("mcpMenu_" + sId);
    if (menu) menu.style.display = "none";
    handleRemoveMcpServer(sId);
  }

  function onRefreshClick(e) {
    if (e) e.stopPropagation();
    var sId = this.getAttribute("data-server");
    var menu = document.getElementById("mcpMenu_" + sId);
    if (menu) menu.style.display = "none";
    handleRefreshMcpServer(sId);
  }

  function onToolToggleChange() {
    var sId = this.getAttribute("data-server");
    var tName = this.getAttribute("data-tool");
    handleToggleMcpTool(sId, tName, this.checked);
  }

  function onBulkBtnClick(e) {
    if (e) e.stopPropagation();
    var action = this.getAttribute("data-action");
    if (action === "enable-all") {
      handleToggleAllBuiltinTools(true);
    } else if (action === "disable-all") {
      handleToggleAllBuiltinTools(false);
    }
  }

  function onMainDropdownToggle() {
    ds.state.builtinToolsOpen = this.open;
  }

  function onSearchInput(e) {
    var query = (e.target.value || "").trim().toLowerCase();
    var toolRows = container.querySelectorAll(".cr-builtin-tool-row");
    var matchedTotal = 0;
    var catGroups = container.querySelectorAll(".cr-builtin-category-group");

    for (var tri = 0; tri < toolRows.length; tri++) {
      var tr = toolRows[tri];
      var tName = (tr.getAttribute("data-tool-name") || "").toLowerCase();
      var tDesc = (tr.getAttribute("data-tool-desc") || "").toLowerCase();
      var matches = !query || tName.indexOf(query) !== -1 || tDesc.indexOf(query) !== -1;
      tr.style.display = matches ? "" : "none";
      if (matches) matchedTotal++;
    }

    for (var cgi = 0; cgi < catGroups.length; cgi++) {
      var cg = catGroups[cgi];
      var visibleChildren = cg.querySelectorAll(".cr-builtin-tool-row");
      var hasVisible = false;
      for (var vci = 0; vci < visibleChildren.length; vci++) {
        if (visibleChildren[vci].style.display !== "none") {
          hasVisible = true;
          break;
        }
      }
      cg.style.display = hasVisible ? "" : "none";
    }

    var noMatchEl = container.querySelector("#crBuiltinNoMatch");
    if (noMatchEl) {
      noMatchEl.style.display = (matchedTotal === 0 && query) ? "block" : "none";
    }
  }

  function onServerSearchInput(e) {
    var q = (e.target.value || "").trim().toLowerCase();
    var cards = container.querySelectorAll(".cr-mcp-card");
    for (var ci = 0; ci < cards.length; ci++) {
      var c = cards[ci];
      var sName = (c.getAttribute("data-server-name") || "").toLowerCase();
      var sDesc = (c.getAttribute("data-server-desc") || "").toLowerCase();
      var sCmd = (c.getAttribute("data-server-cmd") || "").toLowerCase();
      var match = !q || sName.indexOf(q) !== -1 || sDesc.indexOf(q) !== -1 || sCmd.indexOf(q) !== -1;
      c.style.display = match ? "" : "none";
    }
  }

  function onCopyCmdClick(e) {
    if (e) e.stopPropagation();
    var text = this.getAttribute("data-copy");
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
    }
    var btn = this;
    btn.innerHTML = '<span style="color:#3fb950;font-size:11px;">✓</span>';
    setTimeout(function restoreCopyIcon() {
      btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    }, 1200);
  }

  function onDotsBtnClick(e) {
    if (e) e.stopPropagation();
    var sId = this.getAttribute("data-server");
    var menu = document.getElementById("mcpMenu_" + sId);
    if (!menu) return;
    var isShowing = menu.style.display === "block";
    var allMenus = container.querySelectorAll(".cr-mcp-dropdown-menu");
    for (var mi = 0; mi < allMenus.length; mi++) {
      allMenus[mi].style.display = "none";
    }
    menu.style.display = isShowing ? "none" : "block";
  }

  function onContainerDocClick() {
    var allMenus = container.querySelectorAll(".cr-mcp-dropdown-menu");
    for (var mi = 0; mi < allMenus.length; mi++) {
      allMenus[mi].style.display = "none";
    }
  }

  container.onclick = onContainerDocClick;

  var mainDropdown = container.querySelector("#crBuiltinToolsDropdown");
  if (mainDropdown) {
    mainDropdown.ontoggle = onMainDropdownToggle;
  }

  var searchInput = container.querySelector("#crBuiltinToolsSearch");
  if (searchInput) {
    searchInput.oninput = onSearchInput;
  }

  var serverSearch = container.querySelector("#crMcpServerSearch");
  if (serverSearch) {
    serverSearch.oninput = onServerSearchInput;
  }

  var copyBtns = container.querySelectorAll(".cr-mcp-copy-btn");
  for (var cpi = 0; cpi < copyBtns.length; cpi++) {
    copyBtns[cpi].onclick = onCopyCmdClick;
  }

  var dotsBtns = container.querySelectorAll(".cr-mcp-dots-btn");
  for (var dti = 0; dti < dotsBtns.length; dti++) {
    dotsBtns[dti].onclick = onDotsBtnClick;
  }

  var bulkBtns = container.querySelectorAll(".cr-builtin-bulk-btn");
  for (var bii = 0; bii < bulkBtns.length; bii++) {
    bulkBtns[bii].onclick = onBulkBtnClick;
  }

  var bToggles = container.querySelectorAll(".cr-builtin-tool-toggle");
  for (var bIdx = 0; bIdx < bToggles.length; bIdx++) {
    bToggles[bIdx].onchange = onBuiltinToolToggleChange;
  }

  var toggles = container.querySelectorAll(".cr-mcp-toggle");
  for (var j = 0; j < toggles.length; j++) {
    toggles[j].onchange = onToggleChange;
  }

  var editBtns = container.querySelectorAll(".cr-mcp-edit-btn");
  for (var eb = 0; eb < editBtns.length; eb++) {
    editBtns[eb].onclick = onEditClick;
  }

  var delBtns = container.querySelectorAll(".cr-mcp-delete-btn");
  for (var k = 0; k < delBtns.length; k++) {
    delBtns[k].onclick = onDeleteClick;
  }

  var refBtns = container.querySelectorAll(".cr-mcp-refresh-btn");
  for (var m = 0; m < refBtns.length; m++) {
    refBtns[m].onclick = onRefreshClick;
  }

  var toolToggles = container.querySelectorAll(".cr-mcp-tool-toggle");
  for (var n = 0; n < toolToggles.length; n++) {
    toolToggles[n].onchange = onToolToggleChange;
  }
}
