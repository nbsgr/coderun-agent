// tracesView.js
// Reconstructs, reconciles, persists, and renders execution trace tabs, LLM call cards, and tool cards.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';
import * as sh from '../subagents/subagentSessionHelpers.js';

// ==========================================
// EXECUTION TRACES TIMELINE VIEW MANAGER
// ==========================================

function formatStepToolsDecision(stepTools) {
  if (!stepTools || !stepTools.length) return 'Generate response';
  var decisions = [];
  for (var d = 0; d < stepTools.length; d++) {
    var tool = stepTools[d];
    var name = (tool && tool.toolName) || 'Tool';
    var cmd = (tool && tool.command) ? ' (' + tool.command + ')' : '';
    decisions.push('Call ' + name + cmd);
  }
  return decisions.join(', ');
}

function reconstructTracesFromConversation(conv) {
  if (!conv || !conv.messages || !Array.isArray(conv.messages) || !conv.messages.length) return [];
  var runs = [];
  var currentRun = null;
  var currentStep = null;
  var convModel = conv.model || (conv.provider ? conv.provider : 'Model');
  var convProvider = conv.provider || 'ollama';

  for (var i = 0; i < conv.messages.length; i++) {
    var msg = conv.messages[i];
    if (msg.role === 'user') {
      if (currentRun) {
        runs.push(currentRun);
      }
      var nextAssistantMsg = conv.messages[i + 1];
      var runModel = msg.model || (nextAssistantMsg && nextAssistantMsg.model) || convModel;
      var runProvider = msg.provider || (nextAssistantMsg && nextAssistantMsg.provider) || convProvider;
      currentRun = {
        id: 'run_hist_' + (runs.length + 1),
        sessionId: conv.id,
        startedAt: msg.timestamp || Date.now(),
        completedAt: 0,
        durationMs: 0,
        status: 'running',
        provider: runProvider,
        model: runModel,
        user: {
          query: msg.content || '',
          images: msg.images || [],
          context: { workspaceFolder: ds.state.workspaceFolder || '' }
        },
        steps: [],
        finalResponse: { text: '', thinking: '', durationMs: 0 },
        metrics: { totalDurationMs: 0, totalTokens: { input: 0, output: 0, total: 0 }, toolsExecuted: 0, filesTouched: [] }
      };
      currentStep = null;
    } else if (currentRun) {
      if (msg.role === 'assistant') {
        if (msg.model) currentRun.model = msg.model;
        if (msg.provider) currentRun.provider = msg.provider;
        if (msg.tool_calls && msg.tool_calls.length) {
          var stepIndex = currentRun.steps.length + 1;
          var stepTools = [];
          for (var t = 0; t < msg.tool_calls.length; t++) {
            var tc = msg.tool_calls[t];
            var parsedArgs = {};
            try {
              parsedArgs = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : (tc.function.arguments || {});
            } catch (_) {
              parsedArgs = tc.function.arguments || {};
            }
            stepTools.push({
              id: tc.id || ('tool_' + t),
              toolName: tc.function.name,
              command: (parsedArgs && (parsedArgs.command || parsedArgs.file_path || parsedArgs.folder_path || parsedArgs.pattern)) || '',
              input: parsedArgs,
              output: '',
              success: true,
              durationMs: 0
            });
            currentRun.metrics.toolsExecuted += 1;
          }
          currentStep = {
            stepIndex: stepIndex,
            llmCall: {
              model: currentRun.model,
              provider: currentRun.provider,
              messages: { system: 'System context', user: currentRun.user.query, toolResults: null },
              thinking: msg.thinking || '',
              decision: formatStepToolsDecision(stepTools),
              tokens: { input: 0, output: 0, total: 0 },
              durationMs: 0
            },
            toolCalls: stepTools
          };
          currentRun.steps.push(currentStep);
        } else {
          var isErrMsg = !!(msg.error || (typeof msg.content === 'string' && (msg.content.indexOf('Error from provider') !== -1 || msg.content.indexOf('Error: ') === 0 || msg.content.indexOf('Upstream request failed') !== -1 || msg.content.indexOf('Request was aborted') !== -1)));
          currentRun.completedAt = msg.timestamp || Date.now();
          currentRun.durationMs = currentRun.completedAt - currentRun.startedAt;
          if (isErrMsg) {
            currentRun.status = 'failed';
            currentRun.error = msg.error || msg.content;
            currentRun.finalResponse.text = msg.content || msg.error;
            currentRun.finalResponse.error = msg.error || msg.content;
          } else {
            currentRun.status = 'completed';
            currentRun.finalResponse.text = msg.content || '';
            currentRun.finalResponse.thinking = msg.thinking || '';
            if (msg.thinking || msg.content) {
              currentRun.steps.push({
                stepIndex: currentRun.steps.length + 1,
                llmCall: {
                  model: currentRun.model,
                  provider: currentRun.provider,
                  messages: { system: 'System context', user: currentRun.user.query, toolResults: null },
                  thinking: msg.thinking || '',
                  decision: 'Generate response',
                  tokens: { input: 0, output: 0, total: 0 },
                  durationMs: 0
                },
                toolCalls: []
              });
            }
          }
        }
      } else if (msg.role === 'tool' && currentStep) {
        for (var st = 0; st < currentStep.toolCalls.length; st++) {
          if (currentStep.toolCalls[st].id === msg.tool_call_id || !currentStep.toolCalls[st].output) {
            currentStep.toolCalls[st].output = msg.content || 'Completed';
            break;
          }
        }
      }
    }
  }

  if (currentRun) {
    runs.push(currentRun);
  }

  return runs;
}

function reconcileTracesWithConversation(existingTraces, conv) {
  if (!conv || !conv.messages || !Array.isArray(conv.messages) || !conv.messages.length) return existingTraces || [];
  // Do not overwrite recorded live traces (with real steps/tokens) from a partial windowed message tail
  if (Array.isArray(existingTraces) && existingTraces.length > 0 && conv.isWindowed) {
    return existingTraces;
  }
  var reconstructed = reconstructTracesFromConversation(conv);
  if (!reconstructed.length) return existingTraces || [];

  if (!existingTraces || !existingTraces.length) {
    return reconstructed;
  }

  var reconciled = [];
  var traceIdx = 0;

  for (var u = 0; u < reconstructed.length; u++) {
    var rec = reconstructed[u];
    var matchFound = null;

    for (var t = traceIdx; t < existingTraces.length; t++) {
      var et = existingTraces[t];
      var etQuery = (et.user && et.user.query) ? et.user.query.trim() : '';
      var recQuery = (rec.user && rec.user.query) ? rec.user.query.trim() : '';
      if (etQuery === recQuery) {
        matchFound = et;
        traceIdx = t + 1;
        break;
      }
    }

    if (matchFound) {
      if ((!matchFound.steps || !matchFound.steps.length) && matchFound.status !== 'completed' && rec.steps && rec.steps.length) {
        matchFound.steps = rec.steps;
      }
      if (!matchFound.finalResponse || !matchFound.finalResponse.text) {
        if (rec.finalResponse && rec.finalResponse.text) {
          matchFound.finalResponse = rec.finalResponse;
        }
      }
      reconciled.push(matchFound);
    } else {
      reconciled.push(rec);
    }
  }

  while (traceIdx < existingTraces.length) {
    reconciled.push(existingTraces[traceIdx]);
    traceIdx++;
  }

  return reconciled;
}

export function renderTracesView(container) {
  if (!container) return;
  var activeId = ds.state.activeConversationId;
  var traces = [];
  try {
    if (activeId) {
      traces = JSON.parse(localStorage.getItem("coderun_traces_" + activeId) || "[]");
    }

    if (activeId && ds.state.conversations) {
      for (var c = 0; c < ds.state.conversations.length; c++) {
        if (ds.state.conversations[c].id === activeId) {
          var reconciled = reconcileTracesWithConversation(traces, ds.state.conversations[c]);
          if (reconciled && reconciled.length) {
            traces = reconciled;
            try {
              localStorage.setItem("coderun_traces_" + activeId, JSON.stringify(traces));
            } catch (_) {
              // Intentionally ignore storage write errors
            }
          }
          break;
        }
      }
    }
  } catch (err) {
    console.warn('[DASHBOARD] Trace load/reconcile error:', err);
  }

  if (traces.length > 1) {
    traces.sort(sh.compareByStartedAt);
  }

  if (!traces.length) {
    container.innerHTML = 
      '<div class="cr-traces-empty">' +
        '<div class="cr-traces-empty-icon">🪵</div>' +
        '<div class="cr-traces-empty-title">No Traces Recorded Yet</div>' +
        '<div class="cr-traces-empty-desc">Execution traces, LLM decisions, tool calls, and results for this chat will appear here in real time.</div>' +
      '</div>';
    return;
  }

  if (ds.state.activeTraceRunIndex === undefined || ds.state.activeTraceRunIndex == null || ds.state.activeTraceRunIndex >= traces.length) {
    ds.state.activeTraceRunIndex = traces.length - 1;
  }

  var activeIndex = ds.state.activeTraceRunIndex >= 0 ? ds.state.activeTraceRunIndex : 0;
  var activeTrace = traces[activeIndex] || traces[0];

  // Reconcile status if trace is running but conversation ended with an error
  if (activeTrace && activeTrace.status === 'running' && activeId && ds.state.conversations) {
    for (var ci = 0; ci < ds.state.conversations.length; ci++) {
      if (ds.state.conversations[ci].id === activeId) {
        var convMsgs = ds.state.conversations[ci].messages || [];
        if (convMsgs.length > 0) {
          var lastMsg = convMsgs[convMsgs.length - 1];
          if (lastMsg.error || (typeof lastMsg.content === 'string' && (lastMsg.content.indexOf('Error from provider') !== -1 || lastMsg.content.indexOf('Error: ') === 0 || lastMsg.content.indexOf('Upstream request failed') !== -1))) {
            activeTrace.status = 'failed';
            activeTrace.error = lastMsg.error || lastMsg.content;
            activeTrace.completedAt = activeTrace.completedAt || Date.now();
            activeTrace.durationMs = activeTrace.durationMs || activeTrace.completedAt - (activeTrace.startedAt || activeTrace.completedAt);
            if (!activeTrace.finalResponse) activeTrace.finalResponse = {};
            activeTrace.finalResponse.text = lastMsg.error || lastMsg.content;
            activeTrace.finalResponse.error = lastMsg.error || lastMsg.content;
            try {
              localStorage.setItem("coderun_traces_" + activeId, JSON.stringify(traces));
            } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
          }
        }
        break;
      }
    }
  }

  var prevTabsEl = container.querySelector(".cr-trace-run-tabs");
  var prevScrollLeft = prevTabsEl ? prevTabsEl.scrollLeft : null;

  container.innerHTML = buildTraceHtml(activeTrace, activeIndex, traces.length);

  var newTabsEl = container.querySelector(".cr-trace-run-tabs");
  if (newTabsEl) {
    if (prevScrollLeft !== null) {
      newTabsEl.scrollLeft = prevScrollLeft;
    }
    var activeTabBtn = newTabsEl.querySelector(".cr-trace-run-tab.active");
    if (activeTabBtn && typeof activeTabBtn.scrollIntoView === "function") {
      activeTabBtn.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
    }
  }

  var tabButtons = container.querySelectorAll(".cr-trace-run-tab");
  for (var i = 0; i < tabButtons.length; i++) {
    tabButtons[i].onclick = handleTraceRunTabClick;
  }

  var copyButtons = container.querySelectorAll(".cr-trace-copy-btn");
  for (var j = 0; j < copyButtons.length; j++) {
    copyButtons[j].onclick = handleCopyTraceCardClick;
  }

  var fullCopyBtn = container.querySelector(".cr-trace-copy-full-btn");
  if (fullCopyBtn) {
    fullCopyBtn.onclick = handleCopyFullTraceClick;
  }
}

function handleTraceRunTabClick() {
  var idx = parseInt(this.dataset.runIndex, 10);
  if (!isNaN(idx)) {
    ds.state.activeTraceRunIndex = idx;
    var container = document.getElementById("traces-area-container");
    if (container) renderTracesView(container);
  }
}

export function handleCopyTraceCardClick(e) {
  if (e) e.stopPropagation();
  var card = this.closest("[data-copy]");
  if (card) {
    var copyData = card.getAttribute("data-copy") || "";
    copyTextToClipboard(copyData, this);
  }
}

export function handleCopyFullTraceClick(e) {
  if (e) e.stopPropagation();
  var fullData = this.getAttribute("data-full-copy") || "";
  copyTextToClipboard(fullData, this);
}

function copyTextToClipboard(text, btnElement) {
  if (!text) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
    } else {
      var ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    if (btnElement) {
      var originalText = btnElement.textContent;
      btnElement.textContent = "✓ Copied!";
      setTimeout(restoreCopiedButtonText, 1500, btnElement, originalText);
    }
  } catch (_) {
    // Intentionally ignore clipboard write errors
  }
}

function restoreCopiedButtonText(btnElement, originalText) {
  btnElement.textContent = originalText;
}

export function buildLlmCallCardHtml(llmCall, stepIndex) {
  if (!llmCall) return '';
  var rawJson = '';
  try { rawJson = JSON.stringify(llmCall, null, 2); } catch (_) { rawJson = ''; }

  var messagesHtml = '';
  if (llmCall.messages) {
    if (llmCall.messages.system) {
      messagesHtml += '<div class="cr-trace-msg-item"><span class="cr-trace-msg-label">System:</span> <span class="cr-trace-msg-val">' + ds.esc(llmCall.messages.system) + '</span></div>';
    }
    if (llmCall.messages.user) {
      messagesHtml += '<div class="cr-trace-msg-item"><span class="cr-trace-msg-label">User:</span> <span class="cr-trace-msg-val">' + ds.esc(llmCall.messages.user) + '</span></div>';
    }
    if (llmCall.messages.toolResults) {
      messagesHtml += '<div class="cr-trace-msg-item"><span class="cr-trace-msg-label">Tool results:</span> <span class="cr-trace-msg-val">' + ds.esc(llmCall.messages.toolResults) + '</span></div>';
    }
  }

  var responseHtml = '';
  if (llmCall.thinking) {
    responseHtml += '<div class="cr-trace-thought-box"><span class="cr-trace-thought-title">🧠 Thinking</span><p class="cr-trace-thought-text">' + ds.esc(llmCall.thinking) + '</p></div>';
  }
  if (llmCall.content) {
    responseHtml += '<div class="cr-trace-field"><pre class="cr-trace-response">' + ds.esc(llmCall.content) + '</pre></div>';
  }
  if (llmCall.decision) {
    responseHtml += '<div class="cr-trace-decision-box"><span class="cr-trace-decision-label">Decision:</span> ' + ds.esc(llmCall.decision) + '</div>';
  }

  var tokensHtml = '';
  if (llmCall.tokens) {
    tokensHtml = 
      '<div class="cr-trace-tokens-grid">' +
        '<div><span class="cr-trace-token-label">Input:</span> ' + (llmCall.tokens.input ? llmCall.tokens.input.toLocaleString() : '0') + '</div>' +
        '<div><span class="cr-trace-token-label">Output:</span> ' + (llmCall.tokens.output ? llmCall.tokens.output.toLocaleString() : '0') + '</div>' +
      '</div>';
  }

  return (
    '<div class="cr-trace-llm-card" data-copy="' + ds.esc(rawJson) + '">' +
      '<div class="cr-trace-card-topbar">' +
        '<div class="cr-trace-card-title"><span class="cr-trace-card-icon">🤖</span> LLM Call #' + stepIndex + '</div>' +
        '<button type="button" class="cr-trace-copy-btn" title="Copy LLM Call">📋</button>' +
      '</div>' +
      '<div class="cr-trace-field">' +
        '<span class="cr-trace-field-label">Model:</span> ' + ds.esc(llmCall.model || 'Unknown') +
        (llmCall.provider ? ' <span class="cr-trace-badge provider" style="font-size:10px; margin-left:6px; padding:1px 5px;">' + ds.esc(llmCall.provider) + '</span>' : '') +
      '</div>' +
      (messagesHtml ? '<div class="cr-trace-section"><div class="cr-trace-section-title">Messages</div>' + messagesHtml + '</div>' : '') +
      (responseHtml ? '<div class="cr-trace-section"><div class="cr-trace-section-title">Response</div>' + responseHtml + '</div>' : '') +
      (tokensHtml ? '<div class="cr-trace-section"><div class="cr-trace-section-title">Tokens</div>' + tokensHtml + '</div>' : '') +
    '</div>'
  );
}

export function buildToolCallCardHtml(toolCall) {
  if (!toolCall) return '';
  var rawJson = '';
  try { rawJson = JSON.stringify(toolCall, null, 2); } catch (_) { rawJson = ''; }

  var inputStr = '';
  try { inputStr = JSON.stringify(toolCall.input ?? {}, null, 2); } catch (_) { inputStr = String(toolCall.input || ''); }

  var durationText = toolCall.durationMs ? (toolCall.durationMs >= 1000 ? (toolCall.durationMs / 1000).toFixed(1) + 's' : toolCall.durationMs + 'ms') : '';
  var successMark = toolCall.success ? '✓' : '✗';
  var statusClass = toolCall.success ? 'success' : 'failed';

  var outputStr = '';
  if (typeof toolCall.output === 'string') {
    outputStr = toolCall.output;
  } else if (toolCall.output !== null && toolCall.output !== undefined) {
    try {
      outputStr = JSON.stringify(toolCall.output, null, 2);
    } catch (_) {
      outputStr = String(toolCall.output);
    }
  }

  return (
    '<div class="cr-trace-tool-card" data-copy="' + ds.esc(rawJson) + '">' +
      '<div class="cr-trace-card-topbar">' +
        '<div class="cr-trace-card-title"><span class="cr-trace-card-icon">🔧</span> ' + ds.esc(toolCall.toolName || 'tool') + '</div>' +
        '<button type="button" class="cr-trace-copy-btn" title="Copy Tool Call">📋</button>' +
      '</div>' +
      (toolCall.command ? '<div class="cr-trace-field"><div class="cr-trace-field-label">Command:</div><pre class="cr-trace-command-box">' + ds.esc(toolCall.command) + '</pre></div>' : '') +
      (toolCall.id ? '<div class="cr-trace-field">Tool ID <code>' + ds.esc(String(toolCall.id)) + '</code></div>' : '') +
      (toolCall.providerId && toolCall.providerId !== toolCall.id ? '<div>Provider ID <code>' + ds.esc(toolCall.providerId) + '</code></div>' : '') +
      (toolCall.outcomeStatus ? '<div class="cr-trace-field">' + ds.esc(toolCall.outcomeStatus) + '</div>' : '') +
      (toolCall.rawResultUnavailable && toolCall.rawResult == null ? '<div>Historical trace only. Original tool result unavailable.</div>' : '') +
      (toolCall.rawResult ? '<details><summary>Full tool result</summary><pre>' + ds.esc(JSON.stringify(toolCall.rawResult, null, 2)) + '</pre></details>' : '') +
      (inputStr ? '<div class="cr-trace-field"><div class="cr-trace-field-label">Input:</div><pre class="cr-trace-input-box">' + ds.esc(inputStr) + '</pre></div>' : '') +
      '<div class="cr-trace-field">' +
        '<div class="cr-trace-field-label">Output:</div>' +
        '<div class="cr-trace-output-box ' + statusClass + '">' +
          '<span class="cr-trace-status-mark">' + successMark + '</span> ' + ds.esc(toolCall.output == null ? 'No output' : outputStr) +
        '</div>' +
      '</div>' +
      (durationText ? '<div class="cr-trace-field"><span class="cr-trace-field-label">Duration:</span> ' + ds.esc(durationText) + '</div>' : '') +
    '</div>'
  );
}

function buildTraceHtml(trace, activeRunIndex, totalRuns) {
  if (!trace) return '';
  var rawTraceJson = '';
  try { rawTraceJson = JSON.stringify(trace, null, 2); } catch (_) { rawTraceJson = ''; }

  var status = String(trace.status || (trace.error ? 'failed' : 'unknown')).toLowerCase();
  var tone = ['completed', 'failed', 'running'].includes(status) ? status : 'inactive';
  var statusBadge = '<span class="cr-trace-badge ' + tone + '">' + ds.esc(status.replaceAll('_', ' ').toUpperCase()) + '</span>';

  var durationBadge = trace.durationMs ? '<span class="cr-trace-badge duration">⏱ ' + (trace.durationMs / 1000).toFixed(1) + 's</span>' : '';
  var providerBadge = trace.provider ? '<span class="cr-trace-badge provider">' + ds.esc(trace.provider) + '</span>' : '';
  var modelBadge = trace.model ? '<span class="cr-trace-badge model">' + ds.esc(trace.model) + '</span>' : '';
  var totalTokens = (trace.metrics && trace.metrics.totalTokens && trace.metrics.totalTokens.total) ? trace.metrics.totalTokens.total : 0;
  var tokensBadge = totalTokens ? '<span class="cr-trace-badge tokens">📊 ' + totalTokens.toLocaleString() + ' tokens</span>' : '';

  var runTabsHtml = '';
  if (totalRuns > 1) {
    runTabsHtml = '<div class="cr-trace-run-tabs">';
    for (var r = 0; r < totalRuns; r++) {
      var tabActive = (r === activeRunIndex) ? ' active' : '';
      runTabsHtml += '<button type="button" class="cr-trace-run-tab' + tabActive + '" data-run-index="' + r + '">Run #' + (r + 1) + '</button>';
    }
    runTabsHtml += '</div>';
  }

  var timelineHtml = '';

  // 1. User Input & Injected Context
  timelineHtml += 
    '<div class="cr-trace-node">' +
      '<div class="cr-trace-node-header"><span class="cr-trace-dot">●</span> User Input</div>' +
      '<div class="cr-trace-user-box">' +
        '<p class="cr-trace-user-prompt">' + ds.esc(trace.user ? trace.user.query : '') + '</p>' +
        (trace.user && trace.user.context && trace.user.context.workspaceFolder ? '<div class="cr-trace-context-tag">📂 ' + ds.esc(trace.user.context.workspaceFolder) + '</div>' : '') +
      '</div>' +
    '</div>';

  // 2. Steps Flow
  if (trace.steps && trace.steps.length) {
    for (var s = 0; s < trace.steps.length; s++) {
      var step = trace.steps[s];
      if (step.llmCall) {
        timelineHtml += '<div class="cr-trace-connector">▼</div>';
        timelineHtml += buildLlmCallCardHtml(step.llmCall, step.stepIndex || (s + 1));
      }

      if (step.toolCalls && step.toolCalls.length) {
        for (var t = 0; t < step.toolCalls.length; t++) {
          timelineHtml += '<div class="cr-trace-connector">▼</div>';
          timelineHtml += buildToolCallCardHtml(step.toolCalls[t]);
        }
      }
    }
  }

  // 3. Error Card or Final Response
  if (trace.error || status === 'failed') {
    var errDisplay = trace.error || (trace.finalResponse && (trace.finalResponse.error || trace.finalResponse.text)) || 'An error occurred during execution.';
    timelineHtml += '<div class="cr-trace-connector">▼</div>';
    timelineHtml += 
      '<div class="cr-trace-node cr-trace-node-error">' +
        '<div class="cr-trace-node-header"><span class="cr-trace-error-icon">❌</span> Error Response</div>' +
        '<div class="cr-trace-error-box">' +
          '<div class="cr-trace-error-banner">' +
            '<span class="cr-trace-error-symbol">⚠️</span> ' + ds.esc(errDisplay) +
          '</div>' +
        '</div>' +
      '</div>';
  } else if (trace.finalResponse && (trace.finalResponse.text || trace.status === 'completed')) {
    var finalRespText = trace.finalResponse.text || '(Task completed)';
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

  return (
    '<div class="cr-trace-container">' +
      runTabsHtml +
      '<div class="cr-trace-run-header">' +
        '<div class="cr-trace-header-left">' +
          '<span class="cr-trace-run-title">Agent Run #' + (activeRunIndex + 1) + '</span>' +
          providerBadge +
          modelBadge +
          statusBadge +
          durationBadge +
          tokensBadge +
        '</div>' +
        '<button type="button" class="cr-trace-copy-full-btn" data-full-copy="' + ds.esc(rawTraceJson) + '">Copy run</button>' +
      '</div>' +
      '<div class="cr-trace-flow">' +
        timelineHtml +
      '</div>' +
    '</div>'
  );
}

export function saveTraceToLocalStorage(sessionId, trace) {
  if (!sessionId || !trace) return;
  try {
    var existing = JSON.parse(localStorage.getItem("coderun_traces_" + sessionId) || "[]");
    var foundIdx = -1;
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].id === trace.id) {
        foundIdx = i;
        break;
      }
    }

    if (foundIdx >= 0) {
      existing[foundIdx] = trace;
    } else {
      existing.push(trace);
    }
    localStorage.setItem("coderun_traces_" + sessionId, JSON.stringify(existing));

    var allTraces = JSON.parse(localStorage.getItem("coderun_all_traces") || "[]");
    var gIdx = -1;
    for (var j = 0; j < allTraces.length; j++) {
      if (allTraces[j].id === trace.id) {
        gIdx = j;
        break;
      }
    }
    var summaryRecord = {
      id: trace.id,
      sessionId: trace.sessionId,
      startedAt: trace.startedAt,
      durationMs: trace.durationMs,
      status: trace.status,
      provider: trace.provider,
      model: trace.model,
      query: trace.user ? trace.user.query : ''
    };
    if (gIdx >= 0) {
      allTraces[gIdx] = summaryRecord;
    } else {
      allTraces.push(summaryRecord);
    }
    localStorage.setItem("coderun_all_traces", JSON.stringify(allTraces));
  } catch (_) {
    // Intentionally ignore storage write errors
  }
}
