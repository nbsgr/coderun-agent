// rulesPanelManager.js
// Manages Global and Workspace rules editors, line-number gutters, save status, and persistence.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';

// ==========================================
// RULES & CUSTOM INSTRUCTIONS PANEL MANAGER
// ==========================================

function formatRulesTimestamp(d) {
  if (!d) d = new Date();
  var h = d.getHours();
  var m = d.getMinutes();
  var ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  h = h ? h : 12;
  var mStr = m < 10 ? '0' + m : String(m);
  var hStr = h < 10 ? '0' + h : String(h);
  return hStr + ':' + mStr + ' ' + ampm;
}

export function updateRulesGutter(textareaId, gutterId) {
  var ta = document.getElementById(textareaId);
  var gut = document.getElementById(gutterId);
  if (!ta || !gut) return;
  var lines = (ta.value || '').split('\n').length;
  if (lines < 6) lines = 6;
  var html = '';
  for (var i = 1; i <= lines; i++) {
    html += '<div class="cr-gutter-num">' + i + '</div>';
  }
  gut.innerHTML = html;
}

export function setRulesStatus(level, statusType, timeText) {
  var dotEl = document.getElementById(level === 'global' ? "rulesGlobalStatusDot" : "rulesWorkspaceStatusDot");
  var textEl = document.getElementById(level === 'global' ? "rulesGlobalStatusText" : "rulesWorkspaceStatusText");
  var timeEl = document.getElementById(level === 'global' ? "rulesGlobalStatusTime" : "rulesWorkspaceStatusTime");
  if (!dotEl || !textEl) return;

  if (statusType === 'saved') {
    dotEl.className = "cr-rules-status-dot saved";
    textEl.textContent = "Saved";
    if (timeEl) timeEl.textContent = "Last saved: " + (timeText || formatRulesTimestamp());
  } else if (statusType === 'editing') {
    dotEl.className = "cr-rules-status-dot editing";
    textEl.textContent = "Unsaved changes";
    if (timeEl) timeEl.textContent = "";
  } else {
    dotEl.className = "cr-rules-status-dot clean";
    textEl.textContent = "No changes";
    if (timeEl) timeEl.textContent = "";
  }
}

export function handleRulesGlobalTextareaInput() {
  updateRulesGutter("rulesGlobalTextarea", "rulesGlobalGutter");
  setRulesStatus("global", "editing");
}

export function handleRulesWorkspaceTextareaInput() {
  updateRulesGutter("rulesWorkspaceTextarea", "rulesWorkspaceGutter");
  setRulesStatus("workspace", "editing");
}

export function handleRulesGlobalScroll() {
  var ta = document.getElementById("rulesGlobalTextarea");
  var gut = document.getElementById("rulesGlobalGutter");
  if (ta && gut) gut.scrollTop = ta.scrollTop;
}

export function handleRulesWorkspaceScroll() {
  var ta = document.getElementById("rulesWorkspaceTextarea");
  var gut = document.getElementById("rulesWorkspaceGutter");
  if (ta && gut) gut.scrollTop = ta.scrollTop;
}

export function handleRulesGlobalKeyDown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    handleSaveGlobalRules();
  }
}

export function handleRulesWorkspaceKeyDown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    handleSaveWorkspaceRules();
  }
}

export function handleOpenGlobalRulesFile() {
  var path = ds.state.globalRulesPath || '~/.coderun/rules';
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "openFile", path: path });
  }
}

export function handleOpenWorkspaceRulesFile() {
  var path = ds.state.workspaceRulesPath || '.coderunrules';
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "openFile", path: path });
  }
}

export function handleSaveGlobalRules() {
  var textarea = document.getElementById("rulesGlobalTextarea");
  var content = textarea ? textarea.value : '';
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "saveRules", level: "global", content: content });
  }
  setRulesStatus("global", "saved");
  showRulesSaveConfirmation("saveGlobalRulesBtn", "Save");
}

export function handleSaveWorkspaceRules() {
  var textarea = document.getElementById("rulesWorkspaceTextarea");
  var content = textarea ? textarea.value : '';
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "saveRules", level: "workspace", content: content });
  }
  setRulesStatus("workspace", "saved");
  showRulesSaveConfirmation("saveWorkspaceRulesBtn", "Save");
}

function showRulesSaveConfirmation(btnId, originalText) {
  var button = document.getElementById(btnId);
  if (button) {
    button.innerHTML = '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;vertical-align:-1px;margin-right:4px;"><polyline points="20 6 9 17 4 12"/></svg>Saved ✓';
    button.classList.add("saved");
    function resetRulesSaveBtn() {
      var btn = document.getElementById(btnId);
      if (btn) {
        btn.innerHTML = '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;margin-right:4px;"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>' + originalText;
        btn.classList.remove("saved");
      }
    }
    setTimeout(resetRulesSaveBtn, 1500);
  }
}
