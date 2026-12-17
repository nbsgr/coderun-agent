// subagentTracesView.js
// Renders and persists hierarchical subagent execution trace accordions per session.
// Pure functions, traditional function declarations only.

import * as ct from '../subagents/renderChildTimeline.js';
import * as pt from '../subagents/preferChildTrace.js';
import * as ds from '../dashboard/dashboardState.js';
import * as sh from '../subagents/subagentSessionHelpers.js';
import * as tv from './tracesView.js';

// ==========================================
// SUBAGENT EXECUTION TRACES VIEW MANAGER
// ==========================================

function buildSubagentTraceDropdownCardHtml(trace, isOpen, traceIndex) {
  if (!trace) return '';
  var agentId = trace.agentId || trace.id || ('subagent_' + (traceIndex + 1));
  var name = trace.name || (trace.user && trace.user.context && trace.user.context.agentName) || agentId;
  var role = sh.formatSubagentRole(trace.role || 'coder');
  var roleLower = role.toLowerCase();
  var status = sh.formatSubagentStatus(trace.status || 'completed');
  var statusLower = status.toLowerCase();
  var task = trace.task || (trace.user ? trace.user.query : '') || 'Autonomous Task';
  if (trace.contextPrompt) task += '\n\n' + trace.contextPrompt;
  var isRunning = (status === 'RUNNING' || statusLower === 'running');
  var openAttr = isOpen ? ' open' : '';
  var focusedClass = isRunning ? ' cr-subagent-card--focused' : '';

  var idBadgeHtml = '';
  if (agentId && name !== agentId) {
    idBadgeHtml = '<span class="cr-subagent-id-badge" title="Subagent ID: ' + ds.esc(agentId) + '">#' + ds.esc(agentId) + '</span>';
  }

  var steps = (trace && Array.isArray(trace.steps)) ? trace.steps : [];
  var totalTokens = (trace && trace.metrics && trace.metrics.totalTokens) ? trace.metrics.totalTokens : { input: 0, output: 0, total: 0 };
  var inTokens = (totalTokens.input || totalTokens.prompt_tokens) || 0;
  var outTokens = (totalTokens.output || totalTokens.completion_tokens) || 0;
  var totalTokensCount = (totalTokens.total || (inTokens + outTokens)) || 0;
  if (!totalTokensCount && steps.length) {
    for (var si = 0; si < steps.length; si++) {
      var sLlm = steps[si].llmCall && steps[si].llmCall.tokens;
      if (sLlm && typeof sLlm === 'object') {
        inTokens += (sLlm.input || 0);
        outTokens += (sLlm.output || 0);
      }
    }
    totalTokensCount = inTokens + outTokens;
  }
  var durationSec = trace.durationMs ? (trace.durationMs / 1000).toFixed(1) : 0;

  var rawTraceJson = '';
  try { rawTraceJson = JSON.stringify(trace, null, 2); } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }

  var timelineHtml = '';

  // 1. Assigned Goal (Trace node)
  timelineHtml += 
    '<div class="cr-trace-node">' +
      '<div class="cr-trace-node-header"><span class="cr-trace-dot">●</span> Assigned Goal</div>' +
      '<div class="cr-trace-user-box">' +
        '<p class="cr-trace-user-prompt">' + ds.esc(task) + '</p>' +
        (trace.user && trace.user.context && trace.user.context.workspaceFolder ? '<div class="cr-trace-context-tag">📂 ' + ds.esc(trace.user.context.workspaceFolder) + '</div>' : '') +
      '</div>' +
    '</div>';

  // 2. Steps Flow: LLM Call cards + Tool Call cards with connectors
  if (steps.length > 0) {
    for (var s = 0; s < steps.length; s++) {
      var step = steps[s];
      timelineHtml += '<div class="cr-trace-connector">▼</div>';
      timelineHtml += tv.buildLlmCallCardHtml(step.llmCall, step.stepIndex || (s + 1));

      var toolList = step.toolCalls || step.tools || [];
      if (toolList && toolList.length > 0) {
        for (var t = 0; t < toolList.length; t++) {
          timelineHtml += '<div class="cr-trace-connector">▼</div>';
          timelineHtml += tv.buildToolCallCardHtml(toolList[t]);
        }
      }
    }
  }

  // Only show the portion of the final response absent from iteration cards.
  var finalRespText = ct.remainingResponse(steps, trace.finalResponse?.text || trace.finalResponse?.content || '');
  if (trace.error || trace.status === 'failed') {
    var errDisplay = trace.error || (trace.finalResponse && (trace.finalResponse.error || trace.finalResponse.text)) || 'Subagent execution failed.';
    timelineHtml += '<div class="cr-trace-connector">▼</div>';
    timelineHtml += 
      '<div class="cr-trace-node cr-trace-node-error">' +
        '<div class="cr-trace-node-header"><span class="cr-trace-error-icon">❌</span> Error Response</div>' +
        '<div class="cr-trace-error-box">' +
          '<div class="cr-trace-error-banner">' +
            '<span class="cr-trace-error-symbol">⚠️</span> ' + ds.esc(typeof errDisplay === 'string' ? errDisplay : (errDisplay.message || JSON.stringify(errDisplay))) +
          '</div>' +
        '</div>' +
      '</div>';
  } else if (finalRespText) {
    var finalHtml = (typeof window.renderMarkdown === 'function') 
      ? window.renderMarkdown(finalRespText) 
      : '<p class="cr-trace-final-text">' + ds.esc(finalRespText) + '</p>';
    timelineHtml += '<div class="cr-trace-connector">▼</div>';
    timelineHtml += 
      '<div class="cr-trace-node">' +
        '<div class="cr-trace-node-header"><span class="cr-trace-bot-icon">🤖</span> Final Response</div>' +
        '<div class="cr-trace-final-box md-content cr-content-block">' +
          finalHtml +
        '</div>' +
      '</div>';
  }

  var tokenGaugeHtml = (
    '<div class="cr-subagent-tokens-row cr-subagent-token-row" style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.08);">' +
      '<span class="cr-subagent-tokens-badge cr-subagent-token-item">' +
        '<span class="cr-token-icon-label">📊 Tokens:</span> <strong>' + totalTokensCount.toLocaleString() + '</strong> ' +
        '<span class="cr-subagent-token-sub">(In: ' + inTokens.toLocaleString() + ' • Out: ' + outTokens.toLocaleString() + ')' +
        (durationSec ? ' • ⏱ ' + durationSec + 's' : '') + '</span>' +
      '</span>' +
      '<button type="button" class="cr-trace-copy-full-btn" data-full-copy="' + ds.esc(rawTraceJson) + '">📋 Copy Trace</button>' +
    '</div>'
  );

  return (
    '<details class="cr-subagent-card cr-subagent-card--' + statusLower + focusedClass + '" id="subagent_trace_card_' + ds.esc(agentId) + '" data-subagent-id="' + ds.esc(agentId) + '"' + openAttr + '>' +
      '<summary class="cr-subagent-head cr-subagent-card-header">' +
        '<div class="cr-subagent-head-left cr-subagent-card-header-left">' +
          '<span class="cr-subagent-bot-icon">🤖</span>' +
          '<div class="cr-subagent-title-stack">' +
            '<div class="cr-subagent-title-row">' +
              '<span class="cr-subagent-status-dot cr-subagent-status-dot--' + statusLower + '"></span>' +
              '<span class="cr-subagent-name font-bold" title="' + ds.esc(name) + (agentId ? ' (ID: ' + ds.esc(agentId) + ')' : '') + '">' + ds.esc(name) + '</span>' +
              '<span class="cr-subagent-role-badge cr-subagent-role--' + roleLower + '">' + ds.esc(role) + '</span>' +
            '</div>' +
            '<div class="cr-subagent-subtitle-row">' +
              idBadgeHtml +
              '<span class="cr-subagent-task" title="' + ds.esc(task) + '">Task: "' + ds.esc(sh.truncateStr(task, 60)) + '"</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="cr-subagent-head-right cr-subagent-card-header-right">' +
          '<span class="cr-subagent-status cr-subagent-status--' + statusLower + '">● ' + ds.esc(status) + '</span>' +
          '<span class="cr-subagent-chevron"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg></span>' +
        '</div>' +
      '</summary>' +
      '<div class="cr-subagent-body cr-subagent-card-body">' +
        '<div class="cr-subagent-timeline-track cr-subagent-timeline-container cr-trace-timeline" style="padding:16px 12px;">' +
          timelineHtml +
          tokenGaugeHtml +
        '</div>' +
      '</div>' +
    '</details>'
  );
}

export function renderSubagentTracesView(container, targetSubagentId) {
  if (!container) return;
  var activeId = ds.state.activeConversationId;
  var traces = [];
  try {
    if (activeId) {
      traces = JSON.parse(sh.readDashboardSubagentStorage("coderun_subagent_traces_" + activeId) || "[]");
    }
  } catch (parseErr) {
    console.debug('[DASHBOARD] Non-fatal subagent traces parse error:', parseErr ? parseErr.message : parseErr);
    traces = [];
  }

  if (!traces.length && activeId) {
    var activeSubs = sh.getSubagentsForCurrentSession(activeId);
    for (var as = 0; as < activeSubs.length; as++) {
      if (activeSubs[as] && activeSubs[as].trace) {
        traces.push(activeSubs[as].trace);
      }
    }
  }

  if (traces.length > 1) {
    traces.sort(sh.compareByStartedAt);
  }

  if (!traces.length) {
    if (activeId && ds.state.loadingSubagentTraces && ds.state.loadingSubagentTraces[activeId]) {
      container.innerHTML =
        '<div class="cr-traces-empty">' +
          '<div class="cr-traces-empty-icon">⏳</div>' +
          '<div class="cr-traces-empty-title">Loading Subagent Traces...</div>' +
          '<div class="cr-traces-empty-desc">Fetching recorded subagent execution traces for this conversation.</div>' +
        '</div>';
      return;
    }
    container.innerHTML = 
      '<div class="cr-traces-empty">' +
        '<div class="cr-traces-empty-icon">🪵</div>' +
        '<div class="cr-traces-empty-title">No Subagent Traces Recorded Yet</div>' +
        '<div class="cr-traces-empty-desc">Execution traces, LLM decisions, tool calls, and results for subagents in this chat will appear here in real time.</div>' +
      '</div>';
    return;
  }

  var prevOpenIds = {};
  var openDetails = container.querySelectorAll("details[open]");
  for (var od = 0; od < openDetails.length; od++) {
    if (openDetails[od].id) prevOpenIds[openDetails[od].id] = true;
  }

  traces.sort(sh.compareByStartedAt);

  var cardsHtml = '';
  for (var o = 0; o < traces.length; o++) {
    var tr = traces[o];
    var trAgentId = tr.agentId || tr.id || ('subagent_' + (o + 1));
    var cardElId = 'subagent_trace_card_' + trAgentId;
    var isOpen = Boolean(
      (targetSubagentId && (tr.sessionId === targetSubagentId || tr.agentId === targetSubagentId || tr.id === targetSubagentId)) ||
      prevOpenIds[cardElId]
    );
    cardsHtml += buildSubagentTraceDropdownCardHtml(tr, isOpen, o);
  }

  var toolbarHtml = (
    '<div class="cr-subagents-toolbar">' +
      '<div class="cr-subagents-toolbar-left">' +
        '<span class="cr-subagents-title">Subagent Traces</span>' +
        '<span class="cr-subagents-count-badge">' + traces.length + '</span>' +
      '</div>' +
      '<div class="cr-subagents-toolbar-right">' +
        '<span class="cr-subagents-toolbar-desc">Click on any subagent to view complete execution details</span>' +
      '</div>' +
    '</div>'
  );

  container.innerHTML = (
    '<div class="cr-subagents-panel">' +
      toolbarHtml +
      '<div class="cr-subagents-list" id="crSubagentTracesList">' +
        cardsHtml +
      '</div>' +
    '</div>'
  );

  var copyButtons = container.querySelectorAll(".cr-trace-copy-full-btn");
  for (var j = 0; j < copyButtons.length; j++) {
    copyButtons[j].onclick = tv.handleCopyFullTraceClick;
  }

  var cardCopyBtns = container.querySelectorAll(".cr-trace-copy-btn");
  for (var k = 0; k < cardCopyBtns.length; k++) {
    cardCopyBtns[k].onclick = tv.handleCopyTraceCardClick;
  }
}

export function saveSubagentTraceToLocalStorage(parentSessionId, trace) {
  if (!parentSessionId || !trace) return;
  try {
    var traces = JSON.parse(sh.readDashboardSubagentStorage('coderun_subagent_traces_' + parentSessionId) || '[]');
    var foundIndex = -1;
    for (var i = 0; i < traces.length; i++) {
      if (traces[i].id === trace.id) {
        foundIndex = i;
        break;
      }
    }
    if (foundIndex >= 0) {
      if (!pt.preferChildTrace(traces[foundIndex], trace)) return;
      traces[foundIndex] = trace;
    }
    else traces.push(trace);
    sh.writeDashboardSubagentStorage('coderun_subagent_traces_' + parentSessionId, JSON.stringify(traces));
  } catch (saveTrErr) {
    console.debug('[DASHBOARD] Non-fatal subagent trace save error:', saveTrErr ? saveTrErr.message : saveTrErr);
  }
}
