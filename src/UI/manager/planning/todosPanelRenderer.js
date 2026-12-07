// todosPanelRenderer.js
// Parses and merges task checklists and renders floating todos and active subagent chips.
// Pure functions, traditional function declarations only.

import * as cx from '../chats/chatContextState.js';

// ==========================================
// AGENT TODOS & RUNNING SUBAGENTS PANEL
// ==========================================

function parseChecklistItems(planStr) {
  if (typeof planStr !== 'string') return [];
  var items = [];
  var lines = planStr.split('\n');
  var autoId = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    var match = line.match(/^[-*]\s*\[([ \/xX!→>✓])\]\s*(?:#?([0-9a-zA-Z_.-]+)\s*:?|\b(\d+)[.)]\s*)?\s*(.*)$/);
    if (match) {
      autoId++;
      items.push({
        mark: match[1],
        id: match[2] || match[3] || String(autoId),
        desc: match[4] || ''
      });
    }
  }
  return items;
}

function extractPlanString(plan) {
  if (!plan) return '';
  if (typeof plan === 'string') return plan;
  if (typeof plan.rawPlan === 'string' && plan.rawPlan.trim()) return plan.rawPlan;
  return '';
}

export function mergeChatPlan(existingPlan, newPlan) {
  if (!existingPlan) return newPlan;
  if (!newPlan) return existingPlan;

  var existingStr = extractPlanString(existingPlan);
  var newStr = extractPlanString(newPlan);

  if (!existingStr && !newStr) {
    return newPlan;
  }
  if (!existingStr) return newPlan;
  if (!newStr) return existingPlan;

  var existingItems = parseChecklistItems(existingStr);
  var newItems = parseChecklistItems(newStr);

  if (!existingItems.length) return newStr;
  if (!newItems.length) return existingStr;

  var mergedMap = {};
  var orderList = [];

  for (var i = 0; i < existingItems.length; i++) {
    var item = existingItems[i];
    mergedMap[item.id] = item;
    orderList.push(item.id);
  }

  for (var j = 0; j < newItems.length; j++) {
    var newItem = newItems[j];
    if (mergedMap[newItem.id]) {
      mergedMap[newItem.id].mark = newItem.mark;
      mergedMap[newItem.id].desc = newItem.desc;
    } else {
      mergedMap[newItem.id] = newItem;
      orderList.push(newItem.id);
    }
  }

  var lines = [];
  for (var k = 0; k < orderList.length; k++) {
    var key = orderList[k];
    var itm = mergedMap[key];
    lines.push('- [' + itm.mark + '] ' + itm.id + ' ' + itm.desc);
  }
  return lines.join('\n');
}

export function renderTodos(chatCtx, plan) {
  if (!chatCtx.todosPanel) return;
  cx.clearTodosAutoHideTimer();
  chatCtx.todosPanel.style.opacity = '1';
  chatCtx.todosPanel.style.transition = '';

  if (!plan) {
    chatCtx.todosPanel.style.display = 'none';
    return;
  }

  var steps = [];
  var planString = extractPlanString(plan);

  if (planString) {
    var lines = planString.split('\n');
    var autoId = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      var match = line.match(/^[-*]\s*\[([ \/xX!→>✓])\]\s*(?:#?([0-9a-zA-Z_.-]+)\s*:?|\b(\d+)[.)]\s*)?\s*(.*)$/);
      if (match) {
        autoId++;
        var mark = match[1];
        var id = match[2] || match[3] || String(autoId);
        var desc = match[4] || '';
        var status = 'pending';
        if (mark === '/' || mark === '→' || mark === '>') status = 'active';
        if (mark === 'x' || mark === 'X' || mark === '✓') status = 'completed';
        if (mark === '!') status = 'failed';
        steps.push({ id: id, description: desc, status: status });
      }
    }
  } else if (plan.phases && plan.phases.length) {
    for (var pi = 0; pi < plan.phases.length; pi++) {
      var ph = plan.phases[pi];
      if (ph.tasks) {
        for (var ti = 0; ti < ph.tasks.length; ti++) {
          var t = ph.tasks[ti];
          steps.push({
            id: t.id,
            description: '[' + ph.name + '] ' + t.description,
            status: t.status
          });
        }
      }
    }
  } else if (plan.steps) {
    steps = plan.steps;
  }

  if (!steps || !steps.length) {
    chatCtx.todosPanel.style.display = 'none';
    return;
  }

  var completedCount = 0;
  for (var i = 0; i < steps.length; i++) {
    if (steps[i] && steps[i].status === 'completed') {
      completedCount++;
    }
  }
  var totalCount = steps.length;
  var allDone = totalCount > 0 && completedCount === totalCount;

  chatCtx.todosPanel.style.display = 'block';
  if (chatCtx.todosPanel.dataset.collapsed == null && allDone) {
    chatCtx.todosPanel.dataset.collapsed = 'true';
  }
  var isCollapsed = chatCtx.todosPanel.dataset.collapsed === 'true';

  var stepsHtml = '';
  for (var si = 0; si < steps.length; si++) {
    var s = steps[si];
    var statusIcon = '';
    if (s.status === 'completed') {
      statusIcon = '<span class="cr-todo-status completed">' + cx.I.check + '</span>';
    } else if (s.status === 'active' || s.status === 'in_progress') {
      statusIcon = '<span class="cr-todo-status active"><span class="cr-todo-pulse"></span></span>';
    } else if (s.status === 'failed') {
      statusIcon = '<span class="cr-todo-status failed">❌</span>';
    } else {
      statusIcon = '<span class="cr-todo-status pending"><span class="cr-todo-circle"></span></span>';
    }
    stepsHtml +=
      '<div class="cr-todo-item">' +
        statusIcon +
        '<span class="cr-todo-text">' + cx.esc(s.description) + '</span>' +
      '</div>';
  }

  var titleSuffix = allDone ? ' ✓' : '';
  chatCtx.todosPanel.innerHTML =
    '<div class="cr-todos-header">' +
      '<span class="cr-todos-toggle">' + (isCollapsed ? '▶' : '▼') + '</span>' +
      '<span class="cr-todos-title">Todos (' + completedCount + '/' + totalCount + ')' + titleSuffix + '</span>' +
      '<span class="cr-todos-icon"><svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="15" y2="17"/></svg></span>' +
    '</div>' +
    '<div class="cr-todos-list" style="display:' + (isCollapsed ? 'none' : 'block') + '">' +
      stepsHtml +
    '</div>';

  var header = chatCtx.todosPanel.querySelector('.cr-todos-header');
  function onTodosHeaderClick() {
    handleTodosHeaderClick(chatCtx, plan);
  }
  header.onclick = onTodosHeaderClick;

  if (allDone) {
    function onAutoHideTick() {
      cx.handleTodosAutoHide(chatCtx.todosPanel);
    }
    cx.renderState._todosAutoHideTimer = setTimeout(onAutoHideTick, 5000);
  }
  if (chatCtx.msgList && !chatCtx.msgList._autoScrollPaused) {
    cx.scrollBottomSmooth(chatCtx.msgList);
  }
}

function handleTodosHeaderClick(chatCtx, plan) {
  var collapsed = chatCtx.todosPanel.dataset.collapsed === 'true';
  chatCtx.todosPanel.dataset.collapsed = !collapsed;
  renderTodos(chatCtx, plan);
}

export function updateRunningSubagentsPanel(chatCtx) {
  if (!chatCtx) return;
  var panel = chatCtx.runningSubagentsPanel;
  if (!panel) return;
  var subMap = chatCtx.runningSubagents || {};
  var subKeys = Object.keys(subMap);
  if (!subKeys.length) {
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  panel.style.display = 'block';
  var html = '<div class="cr-running-subagents-header">' +
    '<span class="cr-running-subagents-dot"></span>' +
    '<span>Running Subagents (' + subKeys.length + ')</span>' +
    '</div>' +
    '<div class="cr-running-subagents-list">';

  for (var i = 0; i < subKeys.length; i++) {
    var k = subKeys[i];
    var s = subMap[k];
    var roleName = String(s.role || 'coder').toLowerCase();
    var roleCls = 'role-' + roleName;
    var roleBadge = '[' + roleName.toUpperCase() + ']';
    var sName = s.name || s.id || 'Subagent';
    var sTool = s.currentTool ? '(' + s.currentTool + ')' : '(running)';
    var sId = s.id || k;

    html += '<div class="cr-running-subagent-chip" data-subagent-id="' + cx.esc(sId) + '">' +
      '<div class="cr-running-subagent-left">' +
        '<span class="cr-running-subagent-badge ' + cx.esc(roleCls) + '">' + cx.esc(roleBadge) + '</span>' +
        '<span class="cr-running-subagent-name" title="' + cx.esc(s.task || sName) + '">' + cx.esc(sName) + '</span>' +
        '<span class="cr-running-subagent-tool">' + cx.esc(sTool) + '</span>' +
      '</div>' +
      '<button type="button" class="cr-running-subagent-link" data-subagent-id="' + cx.esc(sId) + '" title="View subagent in Subagents tab">Execution ↗</button>' +
      '</div>';
  }
  html += '</div>';
  panel.innerHTML = html;

  var links = panel.querySelectorAll('.cr-running-subagent-link');
  for (var li = 0; li < links.length; li++) {
    function onRunningSubLinkClick(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var aId = ev.currentTarget.getAttribute('data-subagent-id');
      if (window.switchDashboardSubView) {
        window.switchDashboardSubView('subagents', aId);
      }
    }
    links[li].onclick = onRunningSubLinkClick;
  }
  if (chatCtx.msgList && !chatCtx.msgList._autoScrollPaused) {
    cx.scrollBottomSmooth(chatCtx.msgList);
  }
}
