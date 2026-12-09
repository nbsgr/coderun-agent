// dashboardSubagentsView.js
// Renders live subagent accordion cards and dispatches lifecycle controls.
// Pure functions, traditional function declarations only.

import * as ds from '../dashboard/dashboardState.js';
import * as sh from './subagentSessionHelpers.js';
import * as tz from '../traces/subagentTracesView.js';
import * as tx from '../tools/toolCardRenderer.js';

// ==========================================
// DASHBOARD SUBAGENTS PANEL & LIVE EVENTS
// ==========================================

function buildSubagentToolCardHtml(tc) {
  if (!tc) return '';
  var toolName = tc.toolName || tc.name || 'Tool';
  var resolvedKey = tc.outcomeStatus ? tx.resolveUiToolOutcomeStatus(tc) : (tc.success === false ? 'error' : 'success');
  var statusMeta = tx.resolveToolCardStatusMeta(resolvedKey);
  var status = statusMeta.norm;
  var statusLabel = statusMeta.label;

  var inputStr = '';
  try {
    inputStr = typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input || {}, null, 2);
  } catch (_) {
    inputStr = String(tc.input || '');
  }

  var outputStr = '';
  try {
    outputStr = typeof tc.output === 'string' ? tc.output : JSON.stringify(tc.output || '', null, 2);
  } catch (_) {
    outputStr = String(tc.output || '');
  }

  return (
    '<details class="cr-tool-card cr-tool-card--' + status + '">' +
      '<summary class="cr-tool-card-head">' +
        '<span class="cr-tool-card-icon cr-tool-card-icon--' + status + '">' + (status === 'completed' ? '🔧' : (status === 'unknown' ? '•' : '⚠️')) + '</span>' +
        '<span class="cr-tool-card-title-group">' +
          '<span class="cr-tool-card-title">' + ds.esc(toolName) + '</span>' +
          (tc.durationMs ? '<span class="cr-tool-card-subtitle">' + tc.durationMs + 'ms</span>' : '') +
        '</span>' +
        '<span class="cr-tool-card-status cr-tool-card-status--' + status + '">' + ds.esc(statusLabel) + '</span>' +
        '<span class="cr-tool-card-chevron"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg></span>' +
      '</summary>' +
      '<div class="cr-tool-card-body" style="display:block;">' +
        (inputStr && inputStr !== '{}' ?
          '<div class="cr-tool-card-input-block">' +
            '<div class="cr-tool-card-block-label">Tool Input</div>' +
            '<pre class="cr-tool-card-args-pre"><code>' + ds.esc(inputStr) + '</code></pre>' +
          '</div>' : '') +
        '<div class="cr-tool-card-result cr-tool-card-output-block" style="display:block;">' +
          '<div class="cr-tool-card-block-label">Tool Output</div>' +
          '<pre class="cr-tool-card-result-pre">' + ds.esc(outputStr || '(No output recorded)') + '</pre>' +
        '</div>' +
        (tc.checkpointId ?
          '<div class="cr-tool-undo-bar" data-cp-id="' + ds.esc(tc.checkpointId) + '" data-file-path="' + ds.esc(tc.filePath || '') + '" style="margin-top:4px;display:flex;align-items:center;">' +
            (tc.undone || tc.restored ?
              '<span class="cr-action-done" style="font-size:11px;padding:2px 6px;color:#3fb950;display:inline-flex;align-items:center;">✓ Restored</span>' :
              '<button type="button" class="cr-action-btn cr-action-undo" data-cp-id="' + ds.esc(tc.checkpointId) + '" data-file-path="' + ds.esc(tc.filePath || '') + '">↩ Undo</button>') +
          '</div>' : '') +
      '</div>' +
    '</details>'
  );
}

function formatCodeBlock(match, lang, code) {
  var l = (lang || 'text').trim();
  var c = code.trim();
  if ((l.toLowerCase() === 'json' || !l) && (c.startsWith('{') || c.startsWith('['))) {
    try {
      c = JSON.stringify(JSON.parse(c), null, 2);
      if (!l) l = 'json';
    } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  }
  return (
    '<div class="md-code-block">' +
      '<div class="md-code-header">' +
        '<span class="md-code-lang">' + ds.esc(l) + '</span>' +
      '</div>' +
      '<pre><code class="language-' + ds.esc(l) + '">' + ds.esc(c) + '</code></pre>' +
    '</div>'
  );
}

function formatSubagentMarkdown(text) {
  if (!text) return '';
  var str = String(text);
  var trimmed = str.trim();

  var codeBlockMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```$/);
  if (codeBlockMatch) {
    var detectedLang = codeBlockMatch[1] || 'json';
    var innerCode = codeBlockMatch[2].trim();
    try {
      var parsed = JSON.parse(innerCode);
      str = '```' + detectedLang + '\n' + JSON.stringify(parsed, null, 2) + '\n```';
    } catch (_) {
      str = '```' + detectedLang + '\n' + innerCode + '\n```';
    }
  } else if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      var rawParsed = JSON.parse(trimmed);
      str = '```json\n' + JSON.stringify(rawParsed, null, 2) + '\n```';
    } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  }

  if (typeof window !== 'undefined' && typeof window.renderMarkdown === 'function') {
    try {
      var res = window.renderMarkdown(str);
      if (res) return res;
    } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  }
  if (typeof renderMarkdown === 'function') {
    try {
      var res2 = renderMarkdown(str);
      if (res2) return res2;
    } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
  }

  var cbRegex = /```([a-zA-Z0-9_-]*)[ \t]*\n?([\s\S]*?)```/g;
  if (cbRegex.test(str)) {
    return str.replace(/```([a-zA-Z0-9_-]*)[ \t]*\n?([\s\S]*?)```/g, formatCodeBlock);
  }

  return '<p>' + ds.esc(str) + '</p>';
}

function buildSubagentDiffCardHtml(diff) {
  if (!diff) return '';
  var diffId = diff.id || 'diff_' + Date.now();
  var filePath = diff.file_path || 'unknown';
  var isNew = diff.is_new_file || false;
  var originalText = diff.original_content || '';
  var modifiedText = diff.new_content || '';
  var status = diff.status || 'pending';

  var origLines = originalText.split('\n');
  var modLines = modifiedText.split('\n');
  var maxLen = Math.max(origLines.length, modLines.length);
  var additions = 0;
  var deletions = 0;
  var linesHtml = '';

  for (var i = 0; i < maxLen; i++) {
    var o = origLines[i] || '';
    var m = modLines[i] || '';
    if (o === m) {
      linesHtml += '<div class="cr-diff-line cr-diff-line-context">' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-code">' + ds.esc(o) + '</span>' +
      '</div>';
    } else if (!o && m) {
      additions++;
      linesHtml += '<div class="cr-diff-line cr-diff-line-add">' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-code">' + ds.esc(m) + '</span>' +
      '</div>';
    } else if (o && !m) {
      deletions++;
      linesHtml += '<div class="cr-diff-line cr-diff-line-del">' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-code">' + ds.esc(o) + '</span>' +
      '</div>';
    } else {
      deletions++;
      additions++;
      linesHtml += '<div class="cr-diff-line cr-diff-line-del">' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-code">' + ds.esc(o) + '</span>' +
      '</div>' +
      '<div class="cr-diff-line cr-diff-line-add">' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-ln">' + (i + 1) + '</span>' +
        '<span class="cr-diff-code">' + ds.esc(m) + '</span>' +
      '</div>';
    }
  }

  var actionsHtml = '';
  if (status === 'pending') {
    actionsHtml = '<div class="cr-diff-actions">' +
      '<button type="button" class="cr-btn cr-btn-allow cr-diff-accept" data-diff-id="' + ds.esc(diffId) + '">Accept</button>' +
      '<button type="button" class="cr-btn cr-btn-deny cr-diff-reject" data-diff-id="' + ds.esc(diffId) + '">Reject</button>' +
      '<button type="button" class="cr-diff-full-btn" data-diff-id="' + ds.esc(diffId) + '" title="Open in VS Code diff editor">Open Full Diff</button>' +
      '<span class="cr-diff-status" style="display:none"></span>' +
    '</div>';
  } else {
    var isApproved = (status === 'approved' || status === 'accepted' || status === 'applied');
    var isUndone = !!(diff.undone || diff.restored || status === 'restored');
    var statusText = isUndone ? '✓ RESTORED' : (isApproved ? '✓ APPROVED' : (status === 'rejected' ? '✗ REJECTED' : ds.esc(status.toUpperCase())));
    var statusCls = isUndone ? 'allowed cr-diff-status--restored' : (isApproved ? 'allowed cr-diff-status--approved' : (status === 'rejected' ? 'denied cr-diff-status--rejected' : ('cr-diff-status--' + ds.esc(status))));
    var undoBtnHtml = '';
    if (isUndone) {
      undoBtnHtml = '<span class="cr-action-done" style="margin-left:8px;font-size:11px;padding:2px 6px;color:#3fb950;display:inline-flex;align-items:center;">✓ Restored</span>';
    } else if (isApproved || diff.checkpointId) {
      var cpId = diff.checkpointId || '';
      undoBtnHtml = '<button type="button" class="cr-action-btn cr-action-undo" data-cp-id="' + ds.esc(cpId) + '" data-file-path="' + ds.esc(filePath) + '" style="margin-left:8px;font-size:11px;padding:2px 6px;">↩ Undo</button>';
    }
    actionsHtml = '<div class="cr-diff-actions" style="display:flex;align-items:center;">' +
      '<span class="cr-diff-status cr-permission-status ' + statusCls + '">' + statusText + '</span>' +
      undoBtnHtml +
    '</div>';
  }

  var fileSvg = '<svg class="cr-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';

  return '<div class="cr-diff-card" data-diff-id="' + ds.esc(diffId) + '" data-diff-status="' + ds.esc(status) + '" data-file-path="' + ds.esc(filePath) + '" style="margin:8px 0;">' +
    '<div class="cr-diff-head">' +
      fileSvg +
      '<span class="cr-diff-title">' + ds.esc(filePath) + '</span>' +
      '<span class="cr-diff-stats">' +
        '<span class="cr-diff-stat-add">+' + additions + '</span>' +
        '<span class="cr-diff-stat-del">-' + deletions + '</span>' +
      '</span>' +
    '</div>' +
    '<details class="cr-diff-details" open>' +
      '<summary class="cr-diff-summary">' + (isNew ? 'New File' : 'View Changes') + '</summary>' +
      '<div class="cr-diff-body">' + linesHtml + '</div>' +
    '</details>' +
    actionsHtml +
  '</div>';
}

function buildSubagentDropdownCardHtml(subagent, isOpen) {
  if (!subagent) return '';
  var agentId = subagent.agentId || subagent.id || 'subagent';
  var name = subagent.name || (subagent.identity && subagent.identity.name) || (subagent.trace && subagent.trace.name) || agentId;
  var role = sh.formatSubagentRole(subagent.role || (subagent.identity && subagent.identity.role) || (subagent.trace && subagent.trace.role));
  var roleLower = role.toLowerCase();
  var status = sh.formatSubagentStatus(subagent.status);
  var statusLower = status.toLowerCase();
  var task = subagent.task || (subagent.trace && subagent.trace.user && subagent.trace.user.query) || 'Autonomous Task';
  var isRunning = (status === 'RUNNING' || statusLower === 'running');
  var openAttr = isOpen ? ' open' : '';
  var focusedClass = isRunning ? ' cr-subagent-card--focused' : '';

  var idBadgeHtml = '';
  if (agentId && name !== agentId) {
    idBadgeHtml = '<span class="cr-subagent-id-badge" title="Subagent ID: ' + ds.esc(agentId) + '">#' + ds.esc(agentId) + '</span>';
  }

  var trace = subagent.trace || null;
  var steps = (trace && Array.isArray(trace.steps)) ? trace.steps : [];
  var totalTokens = (trace && trace.metrics && trace.metrics.totalTokens) ? trace.metrics.totalTokens : { input: 0, output: 0, total: 0 };
  var durationSec = (trace && trace.durationMs) ? (trace.durationMs / 1000).toFixed(1) : 0;

  var actionsHtml = '';
  if (status === 'RUNNING') {
    actionsHtml = (
      '<button type="button" class="cr-subagent-action-btn cr-subagent-btn cr-subagent-pause-btn" data-agent-id="' + ds.esc(agentId) + '" title="Pause subagent">⏸ Pause</button>' +
      '<button type="button" class="cr-subagent-action-btn cr-subagent-btn cr-subagent-stop-btn cr-subagent-btn--danger" data-agent-id="' + ds.esc(agentId) + '" title="Stop subagent">⏹ Stop</button>'
    );
  } else if (status === 'PAUSED') {
    actionsHtml = (
      '<button type="button" class="cr-subagent-action-btn cr-subagent-btn cr-subagent-resume-btn cr-subagent-btn--primary" data-agent-id="' + ds.esc(agentId) + '" title="Resume subagent">▶ Resume</button>' +
      '<button type="button" class="cr-subagent-action-btn cr-subagent-btn cr-subagent-stop-btn cr-subagent-btn--danger" data-agent-id="' + ds.esc(agentId) + '" title="Stop subagent">⏹ Stop</button>'
    );
  }

  // Error handling
  var err = subagent.error || (trace && (trace.error || (trace.status === 'failed' && trace.finalResponse && trace.finalResponse.text))) || (subagent.result && (subagent.result.failure && subagent.result.failure.message)) || null;
  if (!err && (status === 'FAILED' || (trace && trace.status === 'failed'))) {
    err = (trace && trace.finalResponse && trace.finalResponse.text) ? trace.finalResponse.text : 'Connection or execution error.';
  }

  var errorBannerHtml = '';
  if (err) {
    errorBannerHtml = (
      '<div class="cr-subagent-error-banner" style="background:#2d1515;border:1px solid #7f1d1d;border-radius:8px;padding:12px 14px;margin:8px 0;">' +
        '<div style="display:flex;align-items:center;gap:8px;font-weight:600;color:#f87171;margin-bottom:6px;">' +
          '<span>⚠️</span>' +
          '<span>Error Response</span>' +
        '</div>' +
        '<div style="font-size:12px;color:#fca5a5;line-height:1.4;font-family:monospace;">' + ds.esc(typeof err === 'string' ? err : (err.message || JSON.stringify(err))) + '</div>' +
      '</div>'
    );
  }

  // Thinking and tools
  var innerItemsHtml = '';
  if (steps.length > 0) {
    for (var s = 0; s < steps.length; s++) {
      var step = steps[s];

      if (step.llmCall && step.llmCall.thinking) {
        innerItemsHtml += (
          '<details class="cr-think-block cr-subagent-think-block cr-thinking-block cr-subagent-thinking" open>' +
            '<summary class="cr-think-summary cr-thinking-header">' +
              '<span class="cr-think-icon cr-thinking-icon">🕒</span>' +
              '<span class="cr-think-label cr-thinking-label">Thought process</span>' +
              '<span class="cr-think-chevron cr-thinking-chevron"></span>' +
            '</summary>' +
            '<div class="cr-thinking-body"><pre class="cr-think-pre">' + ds.esc(step.llmCall.thinking) + '</pre></div>' +
          '</details>'
        );
      }

      var toolList = step.toolCalls || step.tools || [];
      if (toolList && toolList.length > 0) {
        innerItemsHtml += '<div class="cr-subagent-tools-section">';
        for (var t = 0; t < toolList.length; t++) {
          innerItemsHtml += buildSubagentToolCardHtml(toolList[t]);
        }
        innerItemsHtml += '</div>';
      }
    }
    if (err) {
      innerItemsHtml += errorBannerHtml;
    }
  } else if (err) {
    innerItemsHtml = errorBannerHtml;
  } else if (status === 'STOPPED') {
    innerItemsHtml = (
      '<div class="cr-subagent-timeline-empty" style="color:#94a3b8;padding:8px 0;">' +
        '<span style="font-size:14px;margin-right:6px;">⏹</span>' +
        '<span>Subagent execution was stopped.</span>' +
      '</div>'
    );
  } else if (status === 'FAILED') {
    innerItemsHtml = (
      '<div class="cr-subagent-timeline-empty" style="color:#f87171;padding:8px 0;">' +
        '<span style="font-size:14px;margin-right:6px;">❌</span>' +
        '<span>Subagent execution failed.</span>' +
      '</div>'
    );
  } else if (status === 'COMPLETED' || (subagent.result && subagent.result.success !== false)) {
    innerItemsHtml = (
      '<div class="cr-subagent-timeline-empty" style="color:#4ade80;padding:8px 0;">' +
        '<span style="font-size:14px;margin-right:6px;">✓</span>' +
        '<span>Subagent completed task successfully.</span>' +
      '</div>'
    );
  } else {
    innerItemsHtml = (
      '<div class="cr-subagent-timeline-empty" style="padding:8px 0;">' +
        '<span class="cr-subagent-empty-dot"></span>' +
        '<span>Initializing subagent agentLoop and workspace context...</span>' +
      '</div>'
    );
  }

  var diffList = (subagent && subagent.diffs) || (trace && trace.diffs) || [];
  if (diffList && diffList.length > 0) {
    innerItemsHtml += '<div class="cr-subagent-diffs-section">';
    innerItemsHtml += '<div class="cr-subagent-block-label" style="font-size:11px;font-weight:600;color:var(--vscode-descriptionForeground,#888);margin:8px 0 4px;">File Changes &amp; Diffs (' + diffList.length + ')</div>';
    for (var df = 0; df < diffList.length; df++) {
      innerItemsHtml += buildSubagentDiffCardHtml(diffList[df]);
    }
    innerItemsHtml += '</div>';
  }

  // Final response
  var finalResponseHtml = '';
  var finalResponseText = (trace && trace.finalResponse && (trace.finalResponse.content || trace.finalResponse.text)) || (subagent.result && (subagent.result.content || subagent.result.summary || subagent.result.output)) || '';
  if (finalResponseText) {
    var renderedMarkdown = formatSubagentMarkdown(finalResponseText);
    finalResponseHtml = (
      '<div class="cr-subagent-task-block" style="margin-top:6px;">' +
        '<div class="cr-subagent-block-label">Subagent Final Response</div>' +
        '<div class="cr-subagent-markdown-output md-content cr-content-block">' + renderedMarkdown + '</div>' +
      '</div>'
    );
  }

  var tokenGaugeHtml = (
    '<div class="cr-subagent-tokens-row cr-subagent-token-row">' +
      '<span class="cr-subagent-tokens-badge cr-subagent-token-item">' +
        '<span class="cr-token-icon-label">📊 Tokens:</span> <strong>' + (totalTokens.total || (totalTokens.input + totalTokens.output) || 0).toLocaleString() + '</strong> ' +
        '<span class="cr-subagent-token-sub">(In: ' + (totalTokens.input || 0).toLocaleString() + ' • Out: ' + (totalTokens.output || 0).toLocaleString() + ')</span>' +
        (durationSec ? '<span class="cr-token-duration-val"> • ⏱ ' + durationSec + 's</span>' : '') +
      '</span>' +
      '<button type="button" class="cr-subagent-view-trace-link" data-subagent-id="' + ds.esc(agentId) + '">View Subagent Traces ↗</button>' +
    '</div>'
  );

  return (
    '<details class="cr-subagent-card cr-subagent-card--' + statusLower + focusedClass + '" id="subagent_card_' + ds.esc(agentId) + '" data-subagent-id="' + ds.esc(agentId) + '"' + openAttr + '>' +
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
          actionsHtml +
          '<span class="cr-subagent-chevron"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg></span>' +
        '</div>' +
      '</summary>' +
      '<div class="cr-subagent-body cr-subagent-card-body">' +
        '<div class="cr-subagent-timeline-track cr-subagent-timeline-container">' +
          '<div class="cr-subagent-task-block">' +
            '<div class="cr-subagent-block-label">Assigned Goal</div>' +
            '<div class="cr-subagent-task-text">' + ds.esc(task) + '</div>' +
          '</div>' +
          innerItemsHtml +
          finalResponseHtml +
          tokenGaugeHtml +
        '</div>' +
      '</div>' +
    '</details>'
  );
}

export function renderSubagentsView(container, targetSubagentId) {
  if (!container) return;
  var activeId = ds.state.activeConversationId;
  var isLoadingSub = Boolean(activeId && ds.state.loadingSubagents && ds.state.loadingSubagents[activeId]);
  if (typeof window !== 'undefined' && window.SubagentPanel && typeof window.SubagentPanel.renderSubagentsView === 'function') {
    if (targetSubagentId) {
      ds.state.activeSubagentId = targetSubagentId;
    }
    window.SubagentPanel.renderSubagentsView(container, targetSubagentId, activeId, { isLoading: isLoadingSub });
    return;
  }
  var subagents = sh.getSubagentsForCurrentSession(activeId);

  if (!subagents || subagents.length === 0) {
    var botAvatarSrc = window.CODERUN_BOT_AVATAR || 'bot-avatar.jpg';
    var botAvatarHtml = '<img class="cr-bot-avatar-img cr-subagent-empty-avatar" src="' + ds.esc(botAvatarSrc) + '" alt="Bot"/>';
    var emptyMsgTitle = isLoadingSub ? 'Loading subagents...' : 'No subagents are created in this chat';
    container.innerHTML = (
      '<div class="cr-subagents-panel">' +
        '<div class="cr-subagents-toolbar">' +
          '<div class="cr-subagents-toolbar-left">' +
            '<span class="cr-subagents-title">Subagents</span>' +
            '<span class="cr-subagents-count-badge">0</span>' +
          '</div>' +
        '</div>' +
        '<div class="cr-subagents-empty">' +
          '<div class="cr-subagents-empty-icon">' +
            '<div class="cr-subagent-empty-avatar-wrap">' +
              botAvatarHtml +
            '</div>' +
          '</div>' +
          '<div class="cr-subagents-empty-title" data-empty="No subagents created">' + emptyMsgTitle + '</div>' +
        '</div>' +
      '</div>'
    );
    var emptyAvatarImg = container.querySelector('.cr-subagent-empty-avatar');
    if (emptyAvatarImg) {
      emptyAvatarImg.addEventListener('error', function handleEmptyAvatarError() {
        this.outerHTML = '<svg class="cr-icon" viewBox="0 0 24 24" fill="currentColor" style="width:36px;height:36px;color:#58a6ff;"><path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7H4a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM7 14v2a1 1 0 1 0 2 0v-2H7zm8 0v2a1 1 0 1 0 2 0v-2h-2zM5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1H5v1z"/></svg>';
      });
    }
    return;
  }

  subagents.sort(sh.compareByStartedAt);

  var existingOpen = container.querySelector ? container.querySelector('.cr-subagent-card[open]') : null;
  var openId = targetSubagentId || (existingOpen ? (existingOpen.getAttribute('data-subagent-id') || existingOpen.getAttribute('data-agent-id')) : ds.state.activeSubagentId);
  if (targetSubagentId) {
    ds.state.activeSubagentId = targetSubagentId;
  }

  var cardsHtml = '';
  for (var c = 0; c < subagents.length; c++) {
    var sub = subagents[c];
    var isSubOpen = Boolean(openId && (sub.agentId === openId || sub.id === openId));
    cardsHtml += buildSubagentDropdownCardHtml(sub, isSubOpen);
  }

  var html = (
    '<div class="cr-subagents-panel">' +
      '<div class="cr-subagents-toolbar">' +
        '<div class="cr-subagents-toolbar-left">' +
          '<span class="cr-subagents-title">Subagents</span>' +
          '<span class="cr-subagents-count-badge">' + subagents.length + '</span>' +
        '</div>' +
        '<div class="cr-subagents-toolbar-right">' +
          '<span class="cr-subagents-toolbar-desc">Click on any subagent to view complete execution details</span>' +
        '</div>' +
      '</div>' +
      '<div class="cr-subagents-list" id="crSubagentsList">' +
        cardsHtml +
      '</div>' +
    '</div>'
  );

  container.innerHTML = html;

  var resumeBtns = container.querySelectorAll('.cr-subagent-resume-btn');
  for (var r = 0; r < resumeBtns.length; r++) {
    resumeBtns[r].onclick = handleSubagentResumeClick;
  }

  var pauseBtns = container.querySelectorAll('.cr-subagent-pause-btn');
  for (var p = 0; p < pauseBtns.length; p++) {
    pauseBtns[p].onclick = handleSubagentPauseClick;
  }

  var stopBtns = container.querySelectorAll('.cr-subagent-stop-btn');
  for (var st = 0; st < stopBtns.length; st++) {
    stopBtns[st].onclick = handleSubagentStopClick;
  }

  var traceLinks = container.querySelectorAll('.cr-subagent-view-trace-link');
  for (var t = 0; t < traceLinks.length; t++) {
    traceLinks[t].onclick = handleSubagentViewTraceClick;
  }

  var diffAcceptBtns = container.querySelectorAll('.cr-diff-accept');
  for (var da = 0; da < diffAcceptBtns.length; da++) {
    function onSubDiffAcceptClick(ev) {
      var btn = ev.currentTarget;
      var dId = btn.getAttribute('data-diff-id');
      if (dId && window.VSCODE_API) {
        window.VSCODE_API.postMessage({ type: 'acceptDiff', diffId: dId, sessionId: activeId });
      }
      if (typeof window.updateSubagentDiffStatus === 'function') {
        window.updateSubagentDiffStatus(activeId, dId, 'approved');
      }
      var c = btn.closest('.cr-diff-card');
      if (c && typeof window.setDiffCardStatus === 'function') {
        window.setDiffCardStatus(c, 'approved');
      }
      try {
        var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + dId + '"]');
        for (var ac = 0; ac < allCards.length; ac++) {
          if (typeof window.setDiffCardStatus === 'function') {
            window.setDiffCardStatus(allCards[ac], 'approved');
          }
        }
        if (typeof window.refreshActiveAgentControls === 'function') {
          window.refreshActiveAgentControls();
        }
      } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
    }
    diffAcceptBtns[da].onclick = onSubDiffAcceptClick;
  }

  var diffRejectBtns = container.querySelectorAll('.cr-diff-reject');
  for (var dr = 0; dr < diffRejectBtns.length; dr++) {
    function onSubDiffRejectClick(ev) {
      var btn = ev.currentTarget;
      var dId = btn.getAttribute('data-diff-id');
      if (dId && window.VSCODE_API) {
        window.VSCODE_API.postMessage({ type: 'rejectDiff', diffId: dId, sessionId: activeId });
      }
      if (typeof window.updateSubagentDiffStatus === 'function') {
        window.updateSubagentDiffStatus(activeId, dId, 'rejected');
      }
      var c = btn.closest('.cr-diff-card');
      if (c && typeof window.setDiffCardStatus === 'function') {
        window.setDiffCardStatus(c, 'rejected');
      }
      try {
        var allCards = document.querySelectorAll('.cr-diff-card[data-diff-id="' + dId + '"]');
        for (var ac = 0; ac < allCards.length; ac++) {
          if (typeof window.setDiffCardStatus === 'function') {
            window.setDiffCardStatus(allCards[ac], 'rejected');
          }
        }
        if (typeof window.refreshActiveAgentControls === 'function') {
          window.refreshActiveAgentControls();
        }
      } catch (_) { console.debug('[DASHBOARD] Non-fatal error:', _); }
    }
    diffRejectBtns[dr].onclick = onSubDiffRejectClick;
  }

  var diffFullBtns = container.querySelectorAll('.cr-diff-full-btn');
  for (var df = 0; df < diffFullBtns.length; df++) {
    function onSubDiffFullClick(ev) {
      var btn = ev.currentTarget;
      var dId = btn.getAttribute('data-diff-id');
      if (dId && window.VSCODE_API) {
        window.VSCODE_API.postMessage({ type: 'openDiffEditor', diffId: dId, sessionId: activeId });
      }
    }
    diffFullBtns[df].onclick = onSubDiffFullClick;
  }

  var undoBtns = container.querySelectorAll('.cr-action-undo');
  for (var u = 0; u < undoBtns.length; u++) {
    function onSubUndoClick(ev) {
      var btn = ev.currentTarget;
      var cpId = btn.getAttribute('data-cp-id');
      var fPath = btn.getAttribute('data-file-path');
      btn.disabled = true;
      btn.innerHTML = '↩ Undoing...';
      if (window.VSCODE_API) {
        window.VSCODE_API.postMessage({
          type: 'undoCheckpoint',
          filePath: fPath,
          checkpointId: cpId,
          sessionId: activeId
        });
      }
    }
    undoBtns[u].onclick = onSubUndoClick;
  }
}

function handleSubagentResumeClick(event) {
  if (event) { event.preventDefault(); event.stopPropagation(); }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'resumeSubagent', agentId: agentId, sessionId: ds.state.activeConversationId });
  }
}

function handleSubagentPauseClick(event) {
  if (event) { event.preventDefault(); event.stopPropagation(); }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'pauseSubagent', agentId: agentId, sessionId: ds.state.activeConversationId });
  }
}

function handleSubagentStopClick(event) {
  if (event) { event.preventDefault(); event.stopPropagation(); }
  var agentId = this.getAttribute('data-agent-id');
  if (agentId && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: 'stopSubagent', agentId: agentId, sessionId: ds.state.activeConversationId, reason: 'Stopped by user from Subagents panel' });
  }
}

function handleSubagentViewTraceClick(event) {
  if (event) { event.preventDefault(); event.stopPropagation(); }
  var agentId = this.getAttribute('data-subagent-id');
  ds.hooks.switchSubView('subagentTraces', agentId);
}

export function handleSubagentEvent(event) {
  if (!event) return;
  var subPayload = event.subagent || {};
  var sId = event.parentSessionId ||
    event.rootSessionId ||
    (event.data && event.data.parentSessionId) ||
    subPayload.parentSessionId ||
    event.sessionId ||
    ds.state.activeConversationId;
  if (!sId) return;
  var subagents = sh.getSubagentsForCurrentSession(sId);
  var agentId = event.agentId || event.subagent_id || event.subagentId || subPayload.agentId || subPayload.id || (event.data && event.data.agentId);
  if (!agentId) return;
  var effStatus = event.status ||
    subPayload.status ||
    (event.result && event.result.status) ||
    (event.data && event.data.status) ||
    (event.type === 'subagent_completed' ? 'completed' : event.type === 'subagent_failed' ? 'failed' : event.type === 'subagent_paused' ? 'paused' : event.type === 'subagent_stopped' ? 'stopped' : 'running');
  var effName = event.name || event.subagentName || subPayload.name || (event.result && event.result.name) || (event.data && event.data.name) || agentId;
  var effRole = event.role || event.subagentRole || subPayload.role || (event.result && event.result.role) || (event.data && event.data.role) || 'coder';
  var effTask = event.task || subPayload.task || (event.data && event.data.task) || '';

  var found = false;
  for (var i = 0; i < subagents.length; i++) {
    if (subagents[i].agentId === agentId || subagents[i].id === agentId) {
      found = true;
      if (effStatus) subagents[i].status = effStatus;
      if (effName) subagents[i].name = effName;
      if (effRole) subagents[i].role = effRole;
      if (effTask) subagents[i].task = effTask;
      if (event.subagentSessionId) subagents[i].sessionId = event.subagentSessionId;
      if (event.result) subagents[i].result = event.result;
      if (event.trace) subagents[i].trace = event.trace;
      if (event.data) {
        for (var k in event.data) {
          subagents[i][k] = event.data[k];
        }
      }
      break;
    }
  }

  if (!found) {
    subagents.push({
      agentId: agentId,
      id: event.id || subPayload.id || agentId,
      name: effName,
      role: effRole,
      status: effStatus,
      task: effTask,
      sessionId: event.subagentSessionId || subPayload.sessionId || '',
      parentSessionId: sId,
      result: event.result || null,
      trace: event.trace || null,
      startedAt: Date.now()
    });
  }

  if (event.trace) {
    tz.saveSubagentTraceToLocalStorage(sId, event.trace);
  }

  try {
    sh.writeDashboardSubagentStorage('coderun_subagents_' + sId, JSON.stringify(subagents));
  } catch (storeErr) { console.debug('[DASHBOARD] Non-fatal error:', storeErr); }

  if (ds.state.subagentCountsBySession) {
    var prevBadgeCount = ds.state.subagentCountsBySession[sId] || 0;
    if (subagents.length > prevBadgeCount) {
      ds.state.subagentCountsBySession[sId] = subagents.length;
      ds.hooks.renderSidebar();
    }
  }

  var subContainer = document.getElementById('subagents-area-container');
  if (subContainer && subContainer.style.display !== 'none' && ds.state.activeConversationId === sId) {
    renderSubagentsView(subContainer);
  }
  var subTracesContainer = document.getElementById('subagent-traces-area-container');
  if (subTracesContainer && subTracesContainer.style.display !== 'none' && ds.state.activeConversationId === sId) {
    tz.renderSubagentTracesView(subTracesContainer);
  }
}
