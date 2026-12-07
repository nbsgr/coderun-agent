// mcpModalForm.js
// Manages MCP server modal dialog, quick-setup templates, runtime toggles, args, and env vars.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';

// ==========================================
// MCP ADD / EDIT MODAL FORM MANAGER
// ==========================================

var mcpModalState = {
  currentMcpTemplate: "github",
  currentMcpRuntime: "node",
  currentEditingMcpServer: null
};

export function handleTemplateCardClick() {
  var tName = this.getAttribute("data-template");
  selectMcpTemplate(tName);
}

export function handleTransportCardStdioClick() {
  setMcpTransportType("stdio");
}

export function handleTransportCardSseClick() {
  setMcpTransportType("sse");
}

export function handleAddEnvVarClick() {
  addEnvVarRow("", "");
}

export function handleEnvRowsContainerClick(e) {
  var target = e.target;
  var btn = target ? target.closest(".cr-mcp-env-del-btn") : null;
  if (btn) {
    var row = btn.closest(".cr-mcp-env-row");
    if (row && row.parentNode) {
      row.parentNode.removeChild(row);
    }
  }
}

export function handleAdvancedDetailsToggle() {
  var toggleText = document.getElementById("mcpAdvToggleText");
  if (toggleText) {
    toggleText.textContent = this.open ? "Hide" : "Show";
  }
}

export function handleViewAllTemplatesClick() {
  selectMcpTemplate("custom");
}

export function handleModalOverlayClick(e) {
  if (e.target === this) {
    closeAddMcpModal();
  }
}

function clearEnvVarRows() {
  var container = document.getElementById("mcpEnvRowsContainer");
  if (container) container.innerHTML = "";
}

function addEnvVarRow(key, val) {
  var container = document.getElementById("mcpEnvRowsContainer");
  if (!container) return;
  var row = document.createElement("div");
  row.className = "cr-mcp-env-row";
  row.innerHTML =
    '<input type="text" class="cr-mcp-form-input cr-mcp-env-key" placeholder="KEY" value="' + ds.esc(key || "") + '">' +
    '<input type="text" class="cr-mcp-form-input cr-mcp-env-val" placeholder="Value" value="' + ds.esc(val || "") + '">' +
    '<button type="button" class="cr-mcp-env-del-btn" title="Delete variable">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<polyline points="3 6 5 6 21 6"></polyline>' +
        '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>' +
      '</svg>' +
    '</button>';
  container.appendChild(row);
}

function getEnvVarsFromRows() {
  var container = document.getElementById("mcpEnvRowsContainer");
  if (!container) return {};
  var rows = container.querySelectorAll(".cr-mcp-env-row");
  var envObj = {};
  for (var i = 0; i < rows.length; i++) {
    var keyInput = rows[i].querySelector(".cr-mcp-env-key");
    var valInput = rows[i].querySelector(".cr-mcp-env-val");
    var k = keyInput ? keyInput.value.trim() : "";
    var v = valInput ? valInput.value : "";
    if (k) {
      envObj[k] = v;
    }
  }
  return envObj;
}

function setMcpTransportType(type) {
  var cardStdio = document.getElementById("mcpTransportCardStdio");
  var cardSse = document.getElementById("mcpTransportCardSse");
  var radioStdio = document.getElementById("mcpRadioStdio");
  var radioSse = document.getElementById("mcpRadioSse");
  var stdioFields = document.getElementById("mcpStdioFields");
  var sseFields = document.getElementById("mcpSseFields");

  var isStdio = (type !== "sse");
  if (cardStdio) {
    if (isStdio) cardStdio.classList.add("active");
    else cardStdio.classList.remove("active");
  }
  if (cardSse) {
    if (!isStdio) cardSse.classList.add("active");
    else cardSse.classList.remove("active");
  }
  if (radioStdio) radioStdio.checked = isStdio;
  if (radioSse) radioSse.checked = !isStdio;

  if (stdioFields) stdioFields.style.display = isStdio ? "block" : "none";
  if (sseFields) sseFields.style.display = isStdio ? "none" : "block";
}

function isPythonCommandStr(cmd) {
  if (!cmd || typeof cmd !== "string") return false;
  var lower = cmd.toLowerCase().trim();
  return (
    lower === "python" ||
    lower === "python3" ||
    lower === "py" ||
    lower === "uvx" ||
    lower.endsWith(".py") ||
    lower.includes("python.exe") ||
    lower.includes("python3.exe")
  );
}

function setMcpRuntime(rName) {
  mcpModalState.currentMcpRuntime = (rName === "python") ? "python" : "node";
  var nodeBtn = document.getElementById("mcpRuntimeNodeBtn");
  var pyBtn = document.getElementById("mcpRuntimePythonBtn");
  if (nodeBtn) {
    if (mcpModalState.currentMcpRuntime === "node") nodeBtn.classList.add("active");
    else nodeBtn.classList.remove("active");
  }
  if (pyBtn) {
    if (mcpModalState.currentMcpRuntime === "python") pyBtn.classList.add("active");
    else pyBtn.classList.remove("active");
  }
  applyMcpTemplateFields(mcpModalState.currentMcpTemplate, mcpModalState.currentMcpRuntime);
}

export function handleRuntimeNodeClick() {
  setMcpRuntime("node");
}

export function handleRuntimePythonClick() {
  setMcpRuntime("python");
}

function applyMcpTemplateFields(tName, runtime) {
  var isPy = (runtime === "python");
  var nameInput = document.getElementById("mcpServerName");
  var cmdInput = document.getElementById("mcpCommand");
  var argsInput = document.getElementById("mcpArgs");
  var urlInput = document.getElementById("mcpUrl");
  var headersInput = document.getElementById("mcpHeaders");

  setMcpTransportType("stdio");
  clearEnvVarRows();

  if (tName === "github") {
    if (nameInput) nameInput.value = "github";
    if (cmdInput) cmdInput.value = isPy ? "uvx" : "npx";
    if (argsInput) argsInput.value = isPy ? "mcp-server-github" : "-y @modelcontextprotocol/server-github";
    addEnvVarRow("GITHUB_PERSONAL_ACCESS_TOKEN", "your_token_here");
  } else if (tName === "web-fetch") {
    if (nameInput) nameInput.value = "web-fetch";
    if (cmdInput) cmdInput.value = isPy ? "uvx" : "npx";
    if (argsInput) argsInput.value = isPy ? "mcp-server-fetch" : "-y @infoinlet/mcp-fetch";
  } else if (tName === "memory") {
    if (nameInput) nameInput.value = "memory";
    if (cmdInput) cmdInput.value = isPy ? "uvx" : "npx";
    if (argsInput) argsInput.value = isPy ? "mcp-server-memory" : "-y @modelcontextprotocol/server-memory";
  } else if (tName === "postgres") {
    if (nameInput) nameInput.value = "postgres";
    if (cmdInput) cmdInput.value = isPy ? "python" : "npx";
    if (argsInput) argsInput.value = isPy ? "-u -m mcp_server_postgres postgresql://localhost/mydb" : "-y @modelcontextprotocol/server-postgres postgresql://localhost/mydb";
  } else if (tName === "mysql") {
    if (nameInput) nameInput.value = "mysql";
    if (cmdInput) cmdInput.value = isPy ? "python" : "npx";
    if (argsInput) argsInput.value = isPy ? "-u -m mcp_server_mysql mysql://root:password@localhost:3306/mydb" : "-y @modelcontextprotocol/server-mysql mysql://root:password@localhost:3306/mydb";
  } else {
    if (nameInput) nameInput.value = "";
    if (cmdInput) cmdInput.value = isPy ? "python" : "npx";
    if (argsInput) argsInput.value = isPy ? "-u server.py" : "";
    if (urlInput) urlInput.value = "";
    if (headersInput) headersInput.value = "";
    addEnvVarRow("", "");
  }
}

function selectMcpTemplate(tName) {
  mcpModalState.currentMcpTemplate = tName || "custom";
  var cards = document.querySelectorAll(".cr-mcp-template-card");
  for (var i = 0; i < cards.length; i++) {
    if (cards[i].getAttribute("data-template") === mcpModalState.currentMcpTemplate) {
      cards[i].classList.add("active");
    } else {
      cards[i].classList.remove("active");
    }
  }

  applyMcpTemplateFields(mcpModalState.currentMcpTemplate, mcpModalState.currentMcpRuntime);
}

export function openAddMcpModal() {
  mcpModalState.currentEditingMcpServer = null;
  var overlay = document.getElementById("mcpModalOverlay");
  var errEl = document.getElementById("mcpModalError");
  if (errEl) {
    errEl.textContent = "";
    errEl.style.display = "none";
  }
  var permInput = document.getElementById("mcpAlwaysAsk");
  if (permInput) permInput.checked = true;

  var advDetails = document.getElementById("mcpAdvancedDetails");
  if (advDetails) advDetails.open = false;
  var toggleText = document.getElementById("mcpAdvToggleText");
  if (toggleText) toggleText.textContent = "Show";

  mcpModalState.currentMcpRuntime = "node";
  var nodeBtn = document.getElementById("mcpRuntimeNodeBtn");
  var pyBtn = document.getElementById("mcpRuntimePythonBtn");
  if (nodeBtn) nodeBtn.classList.add("active");
  if (pyBtn) pyBtn.classList.remove("active");

  selectMcpTemplate("github");

  if (overlay) overlay.style.display = "flex";
}

function formatMcpArgsForInput(args) {
  if (!Array.isArray(args)) return args ? String(args) : "";
  var out = [];
  for (var i = 0; i < args.length; i++) {
    var tok = String(args[i] == null ? "" : args[i]);
    if (/[\s"]/.test(tok)) {
      out.push('"' + tok.replace(/"/g, '\\"') + '"');
    } else {
      out.push(tok);
    }
  }
  return out.join(" ");
}

export function parseMcpArgsString(raw) {
  var result = [];
  if (!raw || typeof raw !== "string") return result;
  var current = "";
  var quote = null;
  var hasToken = false;
  for (var i = 0; i < raw.length; i++) {
    var ch = raw.charAt(i);
    if (quote) {
      if (ch === "\\" && i + 1 < raw.length && raw.charAt(i + 1) === quote) {
        current += quote;
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        result.push(current);
        current = "";
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) result.push(current);
  return result;
}

export function openEditMcpModal(server) {
  if (!server) return;
  mcpModalState.currentEditingMcpServer = server;
  var overlay = document.getElementById("mcpModalOverlay");
  var errEl = document.getElementById("mcpModalError");
  if (errEl) {
    errEl.textContent = "";
    errEl.style.display = "none";
  }

  var nameInput = document.getElementById("mcpServerName");
  var cmdInput = document.getElementById("mcpCommand");
  var argsInput = document.getElementById("mcpArgs");
  var urlInput = document.getElementById("mcpUrl");
  var headersInput = document.getElementById("mcpHeaders");
  var permInput = document.getElementById("mcpAlwaysAsk");
  var cwdInput = document.getElementById("mcpCwd");
  var timeoutInput = document.getElementById("mcpTimeout");

  if (nameInput) nameInput.value = server.name || server.id || "";
  if (cmdInput) cmdInput.value = server.command || "";
  if (argsInput) argsInput.value = Array.isArray(server.args) ? formatMcpArgsForInput(server.args) : (server.args || "");
  if (urlInput) urlInput.value = server.url || "";
  if (headersInput) {
    if (server.headers && typeof server.headers === "object") {
      var hList = [];
      var hKeys = Object.keys(server.headers);
      for (var hi = 0; hi < hKeys.length; hi++) {
        hList.push(hKeys[hi] + ": " + server.headers[hKeys[hi]]);
      }
      headersInput.value = hList.join(", ");
    } else {
      headersInput.value = "";
    }
  }
  if (permInput) permInput.checked = !server.alwaysAllow;
  if (cwdInput) cwdInput.value = server.cwd || "";
  if (timeoutInput) timeoutInput.value = server.timeout || 15;

  var isPy = isPythonCommandStr(server.command || "");
  mcpModalState.currentMcpRuntime = isPy ? "python" : "node";
  var nodeBtn = document.getElementById("mcpRuntimeNodeBtn");
  var pyBtn = document.getElementById("mcpRuntimePythonBtn");
  if (nodeBtn) {
    if (isPy) nodeBtn.classList.remove("active");
    else nodeBtn.classList.add("active");
  }
  if (pyBtn) {
    if (isPy) pyBtn.classList.add("active");
    else pyBtn.classList.remove("active");
  }

  setMcpTransportType(server.transport === "sse" ? "sse" : "stdio");
  clearEnvVarRows();

  var envObj = server.env || {};
  var envKeys = Object.keys(envObj);
  if (envKeys.length > 0) {
    for (var k = 0; k < envKeys.length; k++) {
      addEnvVarRow(envKeys[k], envObj[envKeys[k]]);
    }
  } else {
    addEnvVarRow("", "");
  }

  var cards = document.querySelectorAll(".cr-mcp-template-card");
  for (var i = 0; i < cards.length; i++) {
    cards[i].classList.remove("active");
  }

  if (overlay) overlay.style.display = "flex";
}

export function closeAddMcpModal() {
  mcpModalState.currentEditingMcpServer = null;
  var overlay = document.getElementById("mcpModalOverlay");
  if (overlay) overlay.style.display = "none";
}

export function handleSaveMcpServer() {
  var nameInput = document.getElementById("mcpServerName");
  var nameVal = nameInput ? nameInput.value.trim() : "";
  var errEl = document.getElementById("mcpModalError");

  if (!nameVal) {
    if (errEl) {
      errEl.textContent = "Please enter a server name.";
      errEl.style.display = "block";
      errEl.style.color = "#f85149";
    }
    return;
  }

  var radioSse = document.getElementById("mcpRadioSse");
  var isSse = radioSse && radioSse.checked;

  var serverData = {
    name: nameVal,
    transport: isSse ? "sse" : "stdio",
    alwaysAllow: !((document.getElementById("mcpAlwaysAsk") || {}).checked),
    enabled: true
  };
  if (mcpModalState.currentEditingMcpServer) {
    if (mcpModalState.currentEditingMcpServer.id) serverData.id = mcpModalState.currentEditingMcpServer.id;
    if (mcpModalState.currentEditingMcpServer.builtin !== undefined) serverData.builtin = mcpModalState.currentEditingMcpServer.builtin;
    if (mcpModalState.currentEditingMcpServer.description !== undefined) serverData.description = mcpModalState.currentEditingMcpServer.description;
    if (Array.isArray(mcpModalState.currentEditingMcpServer.disabledTools)) serverData.disabledTools = mcpModalState.currentEditingMcpServer.disabledTools.slice();
  }

  if (isSse) {
    var urlInput = document.getElementById("mcpUrl");
    var urlVal = urlInput ? urlInput.value.trim() : "";
    if (!urlVal) {
      if (errEl) {
        errEl.textContent = "Please enter the server URL.";
        errEl.style.display = "block";
        errEl.style.color = "#f85149";
      }
      return;
    }
    serverData.url = urlVal;

    var headersInput = document.getElementById("mcpHeaders");
    var headersVal = headersInput ? headersInput.value.trim() : "";
    if (headersVal) {
      var hObj = {};
      var pairs = headersVal.split(",");
      for (var i = 0; i < pairs.length; i++) {
        var p = pairs[i].split(":");
        if (p.length >= 2) {
          var k = p[0].trim();
          var v = p.slice(1).join(":").trim();
          if (k) hObj[k] = v;
        }
      }
      serverData.headers = hObj;
    }
  } else {
    var cmdInput = document.getElementById("mcpCommand");
    var cmdVal = cmdInput ? cmdInput.value.trim() : "";
    if (!cmdVal) {
      if (errEl) {
        errEl.textContent = "Please enter a command (e.g. python, node, npx).";
        errEl.style.display = "block";
        errEl.style.color = "#f85149";
      }
      return;
    }
    serverData.command = cmdVal;

    var argsInput = document.getElementById("mcpArgs");
    var argsVal = argsInput ? argsInput.value.trim() : "";
    if (argsVal) {
      serverData.args = parseMcpArgsString(argsVal);
    } else {
      serverData.args = [];
    }

    var envObj = getEnvVarsFromRows();
    if (Object.keys(envObj).length > 0) {
      serverData.env = envObj;
    }
  }

  var cwdInput = document.getElementById("mcpCwd");
  var cwdVal = cwdInput ? cwdInput.value.trim() : "";
  if (cwdVal) {
    serverData.cwd = cwdVal;
  }
  var timeoutInput = document.getElementById("mcpTimeout");
  var timeoutVal = timeoutInput ? parseInt(timeoutInput.value, 10) : 15;
  if (timeoutVal && !isNaN(timeoutVal)) {
    serverData.timeout = timeoutVal;
  }

  if (errEl) {
    errEl.textContent = "Connecting to MCP server and discovering tools...";
    errEl.style.display = "block";
    errEl.style.color = "#d29922";
  }

  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({
      type: "addMcpServer",
      server: serverData
    });
  }
}
