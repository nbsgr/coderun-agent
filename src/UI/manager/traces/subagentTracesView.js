// subagentTracesView.js
// Renders and persists hierarchical subagent execution trace accordions per session.
// Pure functions, traditional function declarations only.

import * as ct from '../subagents/renderChildTimeline.js';
import * as cache from '../subagents/mergeChildCache.js';
import * as ds from '../dashboard/dashboardState.js';
import * as sh from '../subagents/subagentSessionHelpers.js';
import * as tv from './tracesView.js';

// ==========================================
// SUBAGENT EXECUTION TRACES VIEW MANAGER
// ==========================================

function buildSubagentTraceDropdownCardHtml(trace, isOpen, traceIndex, cardId) {
  if (!trace) return '';
  var agentId = trace.agentId || trace.id || ('subagent_' + (traceIndex + 1));
  var name = trace.name || (trace.user && trace.user.context && trace.user.context.agentName) || agentId;
  var role = sh.formatSubagentRole(trace.role || 'coder');
  var status = sh.formatSubagentStatus(trace.status || (trace.error ? 'failed' : trace.finalResponse ? 'completed' : 'pending'));
  var statusLower = status.toLowerCase();
  var task = trace.task || (trace.user ? trace.user.query : '') || 'Autonomous Task';
  if (trace.contextPrompt) task += '\n\n' + trace.contextPrompt;
  var isRunning = statusLower === 'running';
  var openAttr = isOpen ? ' open' : '';
  var focusedClass = isRunning ? ' cr-subagent-card--focused' : '';

  var steps = (trace && Array.isArray(trace.steps)) ? trace.steps : [];
  var totalTokens = (trace && trace.metrics && trace.metrics.totalTokens) ? trace.metrics.totalTokens : { input: 0, output: 0, total: 0 };
  var inTokens = (totalTokens.input || totalTokens.prompt_tokens) || 0;
  var outTokens = (totalTokens.output || totalTokens.completion_tokens) || 0;
  var totalTokensCount = (totalTokens.total || totalTokens.total_tokens || (inTokens + outTokens)) || 0;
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
      if (step.llmCall) {
        timelineHtml += '<div class="cr-trace-connector">▼</div>';
        timelineHtml += tv.buildLlmCallCardHtml(step.llmCall, step.stepIndex || (s + 1));
      }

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
  if (trace.error || statusLower === 'failed') {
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

  var stats = [steps.length + (steps.length === 1 ? ' step' : ' steps')];
  if (totalTokensCount) stats.push(totalTokensCount.toLocaleString() + ' tokens');
  if (durationSec) stats.push(durationSec + 's');
  var model = trace.model || steps[0]?.llmCall?.model;
  var usage = inTokens || outTokens ? inTokens.toLocaleString() + ' in · ' + outTokens.toLocaleString() + ' out' : '';
  return (
    '<details class="cr-subagent-card cr-subagent-card--' + statusLower + focusedClass + '" id="' + ds.esc(cardId) + '" data-subagent-id="' + ds.esc(agentId) + '"' + openAttr + '>' +
      '<summary class="cr-subagent-head cr-child-summary">' +
        '<span class="cr-child-name" title="' + ds.esc(name) + '">' + ds.esc(name) + '</span>' +
        '<span class="cr-subagent-status cr-subagent-status--' + statusLower + '">' + ds.esc(status.replaceAll('_', ' ')) + '</span>' +
        '<span class="cr-subagent-chevron" aria-hidden="true">›</span>' +
        '<span class="cr-child-task">' + ds.esc(sh.truncateStr(task, 180)) + '</span>' +
        '<span class="cr-child-stats">' + ds.esc(role) + ' · ' + ds.esc(stats.join(' · ')) + '</span>' +
      '</summary>' +
      '<div class="cr-child-details">' +
        '<div class="cr-child-meta">' +
          '<span>Agent ID <code>' + ds.esc(agentId) + '</code></span>' +
          (model ? '<span>Model ' + ds.esc(model) + '</span>' : '') +
          (usage ? '<span>' + ds.esc(usage) + '</span>' : '') +
          '<button type="button" class="cr-trace-copy-full-btn" data-full-copy="' + ds.esc(rawTraceJson) + '">Copy trace</button>' +
        '</div>' +
        '<div class="cr-trace-flow">' + timelineHtml + '</div>' +
      '</div>' +
    '</details>'
  );
}

function validTrace(trace) {
  return Boolean(trace && typeof trace === 'object' && !Array.isArray(trace));
}

// Keep the selected run until the asynchronous host response arrives.
var selections = new WeakMap();

export function renderSubagentTracesView(container, targetSubagentId) {
  if (!container) return;
  var activeId = ds.state.activeConversationId;
  var previous = selections.get(container);
  var sameChat = previous?.chat === activeId;
  var selection = { chat: activeId, target: targetSubagentId || (sameChat && previous.target) };
  selections.set(container, selection);
  var traces = [];
  try {
    if (activeId) {
      traces = JSON.parse(sh.readDashboardSubagentStorage("coderun_subagent_traces_" + activeId) || "[]");
    }
  } catch (parseErr) {
    console.debug('[DASHBOARD] Non-fatal subagent traces parse error:', parseErr ? parseErr.message : parseErr);
    traces = [];
  }

  if (!Array.isArray(traces)) traces = [];
  if (!traces.length && activeId) {
    var activeSubs = sh.getSubagentsForCurrentSession(activeId);
    for (var as = 0; as < activeSubs.length; as++) {
      if (activeSubs[as] && activeSubs[as].trace) {
        var child = activeSubs[as];
        traces.push({ ...child.trace, agentId: child.trace.agentId || child.agentId, sessionId: child.trace.sessionId || child.sessionId });
      }
    }
  }

  traces = traces.filter(validTrace);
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

  var prevOpenIds = new Set();
  var openDetails = previous && !sameChat ? [] : container.querySelectorAll("details[open]");
  for (var od = 0; od < openDetails.length; od++) {
    if (openDetails[od].id) prevOpenIds.add(openDetails[od].id);
  }

  traces.sort(sh.compareByStartedAt);

  var targetIndex = -1;
  if (selection.target) {
    for (var i = traces.length - 1; i >= 0; i--) {
      var candidate = traces[i];
      if (candidate.sessionId === selection.target || candidate.id === selection.target) {
        targetIndex = i;
        break;
      }
      if (targetIndex < 0 && candidate.agentId === selection.target) targetIndex = i;
    }
  }

  var cardsHtml = '';
  for (var o = 0; o < traces.length; o++) {
    var tr = traces[o];
    var trAgentId = tr.agentId || tr.id || ('subagent_' + (o + 1));
    var cardElId = 'subagent_trace_card_' + (tr.sessionId || tr.id || trAgentId);
    var isOpen = o === targetIndex || prevOpenIds.has(cardElId);
    cardsHtml += buildSubagentTraceDropdownCardHtml(tr, isOpen, o, cardElId);
  }
  var top = sameChat ? container.querySelector?.('.cr-child-traces')?.scrollTop : 0;

  var toolbarHtml = (
    '<div class="cr-subagents-toolbar">' +
      '<div class="cr-subagents-toolbar-left">' +
        '<span class="cr-subagents-title">Subagent Traces</span>' +
        '<span class="cr-subagents-count-badge">' + traces.length + '</span>' +
      '</div>' +
    '</div>'
  );

  container.innerHTML = (
    '<div class="cr-subagents-panel cr-child-traces">' +
      toolbarHtml +
      '<div class="cr-subagents-list" id="crSubagentTracesList">' +
        cardsHtml +
      '</div>' +
    '</div>'
  );

  var panel = container.querySelector?.('.cr-child-traces');
  if (targetIndex >= 0) {
    selection.target = null;
    container.querySelectorAll('.cr-subagent-card')[targetIndex]?.scrollIntoView?.({ block: 'start' });
  } else if (panel && top) panel.scrollTop = top;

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
    cache.mergeChildCache(parentSessionId, false, [trace], false);
  } catch (saveTrErr) {
    console.debug('[DASHBOARD] Non-fatal subagent trace save error:', saveTrErr ? saveTrErr.message : saveTrErr);
  }
}
