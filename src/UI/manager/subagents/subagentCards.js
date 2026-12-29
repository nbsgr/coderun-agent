// subagentCards.js
// Renders LCS line diffs, tool cards, diff cards, dropdown accordions, and execution streams for subagents.
// Pure functions, traditional function declarations only.

import * as ct from './renderChildTimeline.js';
import * as ss from './subagentStorage.js';
import * as tx from '../tools/toolCardRenderer.js';

// ==========================================
// SUBAGENT DIFF & EXECUTION CARD RENDERERS
// ==========================================

function computeLcsLineDiff(originalText, modifiedText) {
  var origLines = String(originalText || '').split('\n');
  var modLines = String(modifiedText || '').split('\n');
  var m = origLines.length;
  var n = modLines.length;
  var out = [];

  if (m === 0 && n === 0) return out;
  if (m * n > 250000) {
    var prefix = 0;
    while (prefix < m && prefix < n && origLines[prefix] === modLines[prefix]) {
      out.push({ type: 'context', oldLine: prefix + 1, newLine: prefix + 1, text: origLines[prefix] });
      prefix++;
    }
    var suffix = 0;
    while (suffix < (m - prefix) && suffix < (n - prefix) && origLines[m - 1 - suffix] === modLines[n - 1 - suffix]) {
      suffix++;
    }
    for (var oi = prefix; oi < m - suffix; oi++) {
      out.push({ type: 'del', oldLine: oi + 1, newLine: null, text: origLines[oi] });
    }
    for (var mi = prefix; mi < n - suffix; mi++) {
      out.push({ type: 'add', oldLine: null, newLine: mi + 1, text: modLines[mi] });
    }
    for (var si = 0; si < suffix; si++) {
      var oIdx = m - suffix + si;
      var mIdx = n - suffix + si;
      out.push({ type: 'context', oldLine: oIdx + 1, newLine: mIdx + 1, text: origLines[oIdx] });
    }
    return out;
  }

  var dp = [];
  for (var i = 0; i <= m; i++) {
    dp[i] = new Array(n + 1).fill(0);
  }
  for (var r = m - 1; r >= 0; r--) {
    for (var c = n - 1; c >= 0; c--) {
      if (origLines[r] === modLines[c]) {
        dp[r][c] = dp[r + 1][c + 1] + 1;
      } else {
        dp[r][c] = dp[r + 1][c] >= dp[r][c + 1] ? dp[r + 1][c] : dp[r][c + 1];
      }
    }
  }

  var iPos = 0;
  var jPos = 0;
  while (iPos < m && jPos < n) {
    if (origLines[iPos] === modLines[jPos]) {
      out.push({ type: 'context', oldLine: iPos + 1, newLine: jPos + 1, text: origLines[iPos] });
      iPos++;
      jPos++;
    } else if (dp[iPos + 1][jPos] >= dp[iPos][jPos + 1]) {
      out.push({ type: 'del', oldLine: iPos + 1, newLine: null, text: origLines[iPos] });
      iPos++;
    } else {
      out.push({ type: 'add', oldLine: null, newLine: jPos + 1, text: modLines[jPos] });
      jPos++;
    }
  }
  while (iPos < m) {
    out.push({ type: 'del', oldLine: iPos + 1, newLine: null, text: origLines[iPos] });
    iPos++;
  }
  while (jPos < n) {
    out.push({ type: 'add', oldLine: null, newLine: jPos + 1, text: modLines[jPos] });
    jPos++;
  }
  return out;
}

function truncateStr(str, maxLen) {
  if (!str) return '';
  str = String(str).replace(/[\r\n]+/g, ' ').trim();
  if (str.length <= maxLen) return str;
  return str.substring(0, maxLen - 3) + '...';
}

function formatRole(role) {
  var r = String(role || 'coder').toLowerCase();
  if (r === 'architect') return 'ARCHITECT';
  if (r === 'reviewer') return 'REVIEWER';
  if (r === 'debugger') return 'DEBUGGER';
  if (r === 'researcher') return 'RESEARCHER';
  return 'CODER';
}

function formatStatus(status) {
  var s = String(status || 'pending').toLowerCase();
  if (s === 'running') return 'RUNNING';
  if (s === 'paused') return 'PAUSED';
  if (s === 'completed') return 'COMPLETED';
  if (s === 'failed') return 'FAILED';
  if (s === 'stopped') return 'STOPPED';
  if (s === 'cancelled') return 'CANCELLED';
  if (s === 'interrupted') return 'INTERRUPTED';
  if (s === 'max_iterations') return 'ITERATION LIMIT';
  return 'PENDING';
}

export function buildSubagentToolCardHtml(tc) {
  if (!tc) return '';
  var toolName = tc.toolName || tc.name || 'Tool';
  var resolvedKey = tc.outcomeStatus ? tx.resolveUiToolOutcomeStatus(tc) : (tc.success === false ? 'error' : 'success');
  var statusMeta = tx.resolveToolCardStatusMeta(resolvedKey);
  var status = statusMeta.norm;
  var statusLabel = statusMeta.label;

  var inputStr = '';
  try {
    inputStr = typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input ?? {}, null, 2);
  } catch (_) {
    inputStr = String(tc.input ?? '');
  }

  var outputStr = '';
  try {
    outputStr = typeof tc.output === 'string' ? tc.output : JSON.stringify(tc.output ?? '', null, 2);
  } catch (_) {
    outputStr = String(tc.output ?? '');
  }

  return (
    '<details class="cr-tool-card cr-tool-card--' + status + '">' +
      '<summary class="cr-tool-card-head">' +
        '<span class="cr-tool-card-icon cr-tool-card-icon--' + status + '">' + (status === 'completed' ? '🔧' : (status === 'unknown' ? '•' : '⚠️')) + '</span>' +
        '<span class="cr-tool-card-title-group">' +
          '<span class="cr-tool-card-title">' + ss.escHtml(toolName) + '</span>' +
          (tc.durationMs ? '<span class="cr-tool-card-subtitle">' + tc.durationMs + 'ms</span>' : '') +
        '</span>' +
        '<span class="cr-tool-card-status cr-tool-card-status--' + status + '">' + ss.escHtml(statusLabel) + '</span>' +
        '<span class="cr-tool-card-chevron"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg></span>' +
      '</summary>' +
      '<div class="cr-tool-card-body" style="display:block;">' +
        (tc.rawResultUnavailable && tc.rawResult == null ? '<div>Historical trace only. Original tool result unavailable.</div>' : '') +
        (tc.incomplete ? '<div>Interrupted before provider ID arrived</div>' : '') +
        (tc.id ? '<div class="cr-tool-card-block-label">Tool ID</div><code>' + ss.escHtml(String(tc.id)) + '</code>' : '') +
        (tc.providerId && tc.providerId !== tc.id ? '<div>Provider ID <code>' + ss.escHtml(tc.providerId) + '</code></div>' : '') +
        (tc.arguments && typeof tc.arguments === 'string' && tc.arguments !== inputStr ?
          '<div class="cr-tool-card-block-label">Provider arguments</div><pre>' + ss.escHtml(tc.arguments) + '</pre>' : '') +
        (tc.rawResult && typeof tc.rawResult === 'object' ?
          '<details><summary>Full tool result</summary><pre>' + ss.escHtml(JSON.stringify(tc.rawResult, null, 2)) + '</pre></details>' : '') +
        (inputStr ?
          '<div class="cr-tool-card-input-block">' +
            '<div class="cr-tool-card-block-label">Tool Input</div>' +
            '<pre class="cr-tool-card-args-pre"><code>' + ss.escHtml(inputStr) + '</code></pre>' +
          '</div>' : '') +
        '<div class="cr-tool-card-result cr-tool-card-output-block" style="display:block;">' +
          '<div class="cr-tool-card-block-label">Tool Output</div>' +
          '<pre class="cr-tool-card-result-pre">' + ss.escHtml(tc.output == null ? '(No output recorded)' : outputStr) + '</pre>' +
        '</div>' +
        (tc.checkpointId ?
          '<div class="cr-tool-undo-bar" data-cp-id="' + ss.escHtml(tc.checkpointId) + '" data-file-path="' + ss.escHtml(tc.filePath || '') + '" style="margin-top:4px;display:flex;align-items:center;">' +
            (tc.undone || tc.restored ?
              '<span class="cr-action-done" style="font-size:11px;padding:2px 6px;color:#3fb950;display:inline-flex;align-items:center;">✓ Restored</span>' :
              '<button type="button" class="cr-action-btn cr-action-undo" data-cp-id="' + ss.escHtml(tc.checkpointId) + '" data-file-path="' + ss.escHtml(tc.filePath || '') + '">↩ Undo</button>') +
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
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }
  return (
    '<div class="md-code-block">' +
      '<div class="md-code-header">' +
        '<span class="md-code-lang">' + ss.escHtml(l) + '</span>' +
      '</div>' +
      '<pre><code class="language-' + ss.escHtml(l) + '">' + ss.escHtml(c) + '</code></pre>' +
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
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }

  if (typeof window !== 'undefined' && typeof window.renderMarkdown === 'function') {
    try {
      var res = window.renderMarkdown(str);
      if (res) return res;
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }
  if (typeof renderMarkdown === 'function') {
    try {
      var res2 = renderMarkdown(str);
      if (res2) return res2;
    } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
  }

  var cbRegex = /```([a-zA-Z0-9_-]*)[ \t]*\n?([\s\S]*?)```/g;
  if (cbRegex.test(str)) {
    return str.replace(/```([a-zA-Z0-9_-]*)[ \t]*\n?([\s\S]*?)```/g, formatCodeBlock);
  }

  return '<p>' + ss.escHtml(str) + '</p>';
}

export function buildSubagentDiffCardHtml(diff) {
  if (!diff) return '';
  var diffId = diff.id || 'diff_' + Date.now();
  var filePath = diff.file_path || 'unknown';
  var isNew = diff.is_new_file || false;
  var originalText = diff.original_content || '';
  var modifiedText = diff.new_content || '';
  var status = diff.status || 'pending';

  var diffOps = computeLcsLineDiff(originalText, modifiedText);
  var additions = 0;
  var deletions = 0;
  var linesHtml = '';

  for (var i = 0; i < diffOps.length; i++) {
    var op = diffOps[i];
    if (op.type === 'context') {
      linesHtml += '<div class="cr-diff-line cr-diff-line-context">' +
        '<span class="cr-diff-ln">' + op.oldLine + '</span>' +
        '<span class="cr-diff-ln">' + op.newLine + '</span>' +
        '<span class="cr-diff-code">' + ss.escHtml(op.text) + '</span>' +
      '</div>';
    } else if (op.type === 'add') {
      additions++;
      linesHtml += '<div class="cr-diff-line cr-diff-line-add">' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-ln">' + op.newLine + '</span>' +
        '<span class="cr-diff-code">' + ss.escHtml(op.text) + '</span>' +
      '</div>';
    } else if (op.type === 'del') {
      deletions++;
      linesHtml += '<div class="cr-diff-line cr-diff-line-del">' +
        '<span class="cr-diff-ln">' + op.oldLine + '</span>' +
        '<span class="cr-diff-ln"></span>' +
        '<span class="cr-diff-code">' + ss.escHtml(op.text) + '</span>' +
      '</div>';
    }
  }

  var actionsHtml = '';
  if (status === 'pending') {
    actionsHtml = '<div class="cr-diff-actions">' +
      '<button type="button" class="cr-btn cr-btn-allow cr-diff-accept" data-diff-id="' + ss.escHtml(diffId) + '">Accept</button>' +
      '<button type="button" class="cr-btn cr-btn-deny cr-diff-reject" data-diff-id="' + ss.escHtml(diffId) + '">Reject</button>' +
      '<button type="button" class="cr-diff-full-btn" data-diff-id="' + ss.escHtml(diffId) + '" title="Open in VS Code diff editor">Open Full Diff</button>' +
      '<span class="cr-diff-status" style="display:none"></span>' +
    '</div>';
  } else {
    var isApproved = (status === 'approved' || status === 'accepted' || status === 'applied');
    var isUndone = !!(diff.undone || diff.restored || status === 'restored');
    var statusText = isUndone ? '✓ RESTORED' : (isApproved ? '✓ APPROVED' : (status === 'rejected' ? '✗ REJECTED' : ss.escHtml(status.toUpperCase())));
    var statusCls = isUndone ? 'allowed cr-diff-status--restored' : (isApproved ? 'allowed cr-diff-status--approved' : (status === 'rejected' ? 'denied cr-diff-status--rejected' : ('cr-diff-status--' + ss.escHtml(status))));
    var undoBtnHtml = '';
    if (isUndone) {
      undoBtnHtml = '<span class="cr-action-done" style="margin-left:8px;font-size:11px;padding:2px 6px;color:#3fb950;display:inline-flex;align-items:center;">✓ Restored</span>';
    } else if (isApproved || diff.checkpointId) {
      var cpId = diff.checkpointId || '';
      undoBtnHtml = '<button type="button" class="cr-action-btn cr-action-undo" data-cp-id="' + ss.escHtml(cpId) + '" data-file-path="' + ss.escHtml(filePath) + '" style="margin-left:8px;font-size:11px;padding:2px 6px;">↩ Undo</button>';
    }
    actionsHtml = '<div class="cr-diff-actions" style="display:flex;align-items:center;">' +
      '<span class="cr-diff-status cr-permission-status ' + statusCls + '">' + statusText + '</span>' +
      undoBtnHtml +
    '</div>';
  }

  var fileSvg = '<svg class="cr-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';

  return '<div class="cr-diff-card" data-diff-id="' + ss.escHtml(diffId) + '" data-diff-status="' + ss.escHtml(status) + '" data-file-path="' + ss.escHtml(filePath) + '" style="margin:8px 0;">' +
    '<div class="cr-diff-head">' +
      fileSvg +
      '<span class="cr-diff-title">' + ss.escHtml(filePath) + '</span>' +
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

export function buildSubagentDropdownCardHtml(subagent, isOpen) {
  var agentId = subagent.agentId || subagent.id || 'subagent';
  var name = subagent.name || (subagent.identity && subagent.identity.name) || (subagent.trace && subagent.trace.name) || agentId;
  var role = formatRole(subagent.role);
  var roleLower = role.toLowerCase();
  var status = String(subagent.status || 'running').toLowerCase();
  var statusLabel = formatStatus(status);
  var task = subagent.task || (subagent.trace && subagent.trace.user && subagent.trace.user.query) || 'Assigned task';
  var isRunning = (status === 'running');
  var openAttr = isOpen ? ' open' : '';
  var focusedClass = isRunning ? ' cr-subagent-card--focused' : '';

  var idBadgeHtml = '';
  if (agentId && name !== agentId) {
    idBadgeHtml = '<span class="cr-subagent-id-badge" title="Subagent ID: ' + ss.escHtml(agentId) + '">#' + ss.escHtml(agentId) + '</span>';
  }

  // Controls for paused / running states
  var controlsHtml = '';
  if (status === 'paused') {
    controlsHtml += '<button type="button" class="cr-subagent-action-btn cr-subagent-resume-btn" data-agent-id="' + ss.escHtml(agentId) + '" title="Resume subagent execution">▶ Resume</button>';
    controlsHtml += '<button type="button" class="cr-subagent-action-btn cr-subagent-stop-btn" data-agent-id="' + ss.escHtml(agentId) + '" title="Stop subagent">■ Stop</button>';
  } else if (status === 'running') {
    controlsHtml += '<button type="button" class="cr-subagent-action-btn cr-subagent-pause-btn" data-agent-id="' + ss.escHtml(agentId) + '" title="Pause subagent at iteration boundary">⏸ Pause</button>';
    controlsHtml += '<button type="button" class="cr-subagent-action-btn cr-subagent-stop-btn" data-agent-id="' + ss.escHtml(agentId) + '" title="Stop subagent">■ Stop</button>';
  }

  // Extract thinking and tool calls from trace or subagent object
  var trace = subagent.trace || null;
  var allThinking = subagent.thinking || '';
  var allToolCalls = Array.isArray(subagent.toolCalls) ? subagent.toolCalls.slice() : [];
  var totalTokens = { input: 0, output: 0, total: 0 };
  var durationSec = 0;

  if (trace) {
    if ((trace.metrics && trace.metrics.totalTokens) || trace.totalTokens) {
      totalTokens = (trace.metrics && trace.metrics.totalTokens) || trace.totalTokens;
    }
    if (trace.durationMs) {
      durationSec = (trace.durationMs / 1000).toFixed(1);
    }
    if (trace.steps && trace.steps.length) {
      for (var s = 0; s < trace.steps.length; s++) {
        var step = trace.steps[s];
        if (step.llmCall && step.llmCall.thinking) {
          allThinking += (allThinking ? '\n\n' : '') + step.llmCall.thinking;
        }
        if (step.toolCalls && step.toolCalls.length) {
          for (var tc = 0; tc < step.toolCalls.length; tc++) {
            allToolCalls.push(step.toolCalls[tc]);
          }
        }
      }
    }
    if (trace.finalResponse && trace.finalResponse.thinking && !allThinking) {
      allThinking = trace.finalResponse.thinking;
    }
  }

  // Thinking section html
  var thinkingHtml = '';
  if (allThinking && !trace?.steps?.some(hasStepThinking)) {
    thinkingHtml = (
      '<details class="cr-think-block cr-subagent-think-block">' +
        '<summary class="cr-think-summary">' +
          '<span class="cr-think-icon">🕒</span>' +
          '<span class="cr-think-label">Thought process</span>' +
          '<span class="cr-think-chevron"></span>' +
        '</summary>' +
        '<pre class="cr-think-pre">' + ss.escHtml(allThinking) + '</pre>' +
      '</details>'
    );
  }

  // Tools section html
  var toolsHtml = '';
  if (allToolCalls && allToolCalls.length && !trace?.steps?.length) {
    toolsHtml += '<div class="cr-subagent-tools-section">';
    toolsHtml += '<div class="cr-subagent-block-label">Executed Tools (' + allToolCalls.length + ')</div>';
    for (var t = 0; t < allToolCalls.length; t++) {
      toolsHtml += buildSubagentToolCardHtml(allToolCalls[t]);
    }
    toolsHtml += '</div>';
  }

  var diffsHtml = '';
  var diffList = (subagent && subagent.diffs) || (trace && trace.diffs) || [];
  if (diffList && diffList.length) {
    diffsHtml += '<div class="cr-subagent-diffs-section">';
    diffsHtml += '<div class="cr-subagent-block-label" style="font-size:11px;font-weight:600;color:var(--vscode-descriptionForeground,#888);margin:8px 0 4px;">File Changes &amp; Diffs (' + diffList.length + ')</div>';
    for (var df = 0; df < diffList.length; df++) {
      diffsHtml += buildSubagentDiffCardHtml(diffList[df]);
    }
    diffsHtml += '</div>';
  }

  // Error handling
  var err = subagent.error || (trace && (trace.error || (trace.status === 'failed' && trace.finalResponse && trace.finalResponse.text))) || (subagent.result && subagent.result.failure && subagent.result.failure.message) || null;
  if (!err && (status === 'failed' || (trace && trace.status === 'failed'))) {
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
        '<div style="font-size:12px;color:#fca5a5;line-height:1.4;font-family:monospace;">' + ss.escHtml(typeof err === 'string' ? err : (err.message || JSON.stringify(err))) + '</div>' +
      '</div>'
    );
  }

  // Final Response if any
  var finalResponseHtml = '';
  var finalRespText = (trace && trace.finalResponse && (trace.finalResponse.text || trace.finalResponse.content)) || (subagent.result && (subagent.result.content || subagent.result.summary || subagent.result.output)) || '';
  if (trace?.steps?.length) {
    var timeline = ct.renderChildTimeline(trace.steps, buildSubagentToolCardHtml, formatSubagentMarkdown);
    if (timeline) {
      thinkingHtml += timeline;
      toolsHtml = '';
      finalRespText = ct.remainingResponse(trace.steps, finalRespText);
    }
  }
  if (finalRespText) {
    var renderedMarkdown = formatSubagentMarkdown(finalRespText);
    finalResponseHtml = (
      '<div class="cr-subagent-task-block" style="margin-top:6px;">' +
        '<div class="cr-subagent-block-label">Subagent Final Response</div>' +
        '<div class="cr-subagent-markdown-output md-content cr-content-block">' + renderedMarkdown + '</div>' +
      '</div>'
    );
  }

  // Empty state if no steps or output yet
  var emptyStateHtml = '';
  if (!allThinking && (!allToolCalls || allToolCalls.length === 0) && !err && !finalResponseHtml) {
    if (['cancelled', 'interrupted', 'max_iterations'].includes(status)) {
      emptyStateHtml = '<div class="cr-subagent-timeline-empty">' + statusLabel + '</div>';
    } else if (status === 'stopped') {
      emptyStateHtml = '<div class="cr-subagent-timeline-empty" style="color:#94a3b8;padding:8px 0;"><span style="font-size:14px;margin-right:6px;">⏹</span><span>Subagent execution was stopped.</span></div>';
    } else if (status === 'failed') {
      emptyStateHtml = '<div class="cr-subagent-timeline-empty" style="color:#f87171;padding:8px 0;"><span style="font-size:14px;margin-right:6px;">❌</span><span>Subagent execution failed.</span></div>';
    } else if (status === 'completed' || (subagent.result && subagent.result.success !== false)) {
      emptyStateHtml = '<div class="cr-subagent-timeline-empty" style="color:#4ade80;padding:8px 0;"><span style="font-size:14px;margin-right:6px;">✓</span><span>Subagent completed task successfully.</span></div>';
    } else {
      emptyStateHtml = '<div class="cr-subagent-timeline-empty" style="padding:8px 0;"><span class="cr-subagent-empty-dot"></span><span>Initializing subagent agentLoop and workspace context...</span></div>';
    }
  }

  return (
    '<details class="cr-subagent-card cr-subagent-card--' + status + focusedClass + '" data-subagent-id="' + ss.escHtml(subagent.sessionId || agentId) + '"' + openAttr + '>' +
      '<summary class="cr-subagent-head">' +
        '<div class="cr-subagent-head-left">' +
          '<span class="cr-subagent-bot-icon">🤖</span>' +
          '<div class="cr-subagent-title-stack">' +
            '<div class="cr-subagent-title-row">' +
              '<span class="cr-subagent-status-dot cr-subagent-status-dot--' + status + '"></span>' +
              '<span class="cr-subagent-name" title="' + ss.escHtml(name) + (agentId ? ' (ID: ' + ss.escHtml(agentId) + ')' : '') + '">' + ss.escHtml(name) + '</span>' +
              '<span class="cr-subagent-role-badge cr-subagent-role--' + roleLower + '">' + role + '</span>' +
            '</div>' +
            '<div class="cr-subagent-subtitle-row">' +
              idBadgeHtml +
              '<span class="cr-subagent-task" title="' + ss.escHtml(task) + '">Task: "' + ss.escHtml(truncateStr(task, 60)) + '"</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="cr-subagent-head-right">' +
          '<span class="cr-subagent-status cr-subagent-status--' + status + '">● ' + ss.escHtml(statusLabel) + '</span>' +
          controlsHtml +
          '<span class="cr-subagent-chevron"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg></span>' +
        '</div>' +
      '</summary>' +
      '<div class="cr-subagent-body">' +
        '<div class="cr-subagent-timeline-track">' +
          '<div class="cr-subagent-task-block">' +
            '<div class="cr-subagent-block-label">Assigned Goal</div>' +
            '<div class="cr-subagent-task-text">' + ss.escHtml(task + (trace?.contextPrompt ? '\n\n' + trace.contextPrompt : '')) + '</div>' +
          '</div>' +
          thinkingHtml +
          toolsHtml +
          diffsHtml +
          errorBannerHtml +
          finalResponseHtml +
          emptyStateHtml +
          '<div class="cr-subagent-tokens-row cr-subagent-token-row">' +
            '<span class="cr-subagent-tokens-badge cr-subagent-token-item">' +
              '<span class="cr-token-icon-label">📊 Tokens:</span> <strong>' + (totalTokens.total || (totalTokens.input + totalTokens.output) || 0).toLocaleString() + '</strong> ' +
              '<span class="cr-subagent-token-sub">(Input: ' + (totalTokens.input || 0).toLocaleString() + ', Output: ' + (totalTokens.output || 0).toLocaleString() + ')' +
              (durationSec ? ' • ⏱ ' + durationSec + 's' : '') + '</span>' +
            '</span>' +
            '<button type="button" class="cr-subagent-view-trace-link" data-subagent-id="' + ss.escHtml(subagent.sessionId || subagent.trace?.sessionId || agentId) + '">View Subagent Traces ↗</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</details>'
  );
}

export function buildSubagentExecutionChatHtml(subagent) {
  if (!subagent) return '';
  var agentId = subagent.agentId || subagent.id || 'subagent';
  var status = formatStatus(subagent.status);
  var task = subagent.task || 'Autonomous Task';
  var trace = subagent.trace || null;
  var steps = (trace && Array.isArray(trace.steps)) ? trace.steps : [];
  var botAvatarSrc = (typeof window !== 'undefined' && window.CODERUN_BOT_AVATAR) ? window.CODERUN_BOT_AVATAR : 'bot-avatar.jpg';

  var innerItemsHtml = '';
  var totalTokens = trace?.metrics?.totalTokens || (trace && trace.totalTokens) ? trace.totalTokens : { input: 0, output: 0, total: 0 };
  var finalResponseText = '';

  finalResponseText = ct.remainingResponse(steps, trace?.finalResponse?.text || trace?.finalResponse?.content || subagent.result?.content || '');

    var err = subagent.error || (trace && (trace.error || (trace.status === 'failed' && trace.finalResponse && trace.finalResponse.text))) || (subagent.result && subagent.result.failure && subagent.result.failure.message) || null;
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
          '<div style="font-size:12px;color:#fca5a5;line-height:1.4;">' + ss.escHtml(typeof err === 'string' ? err : (err.message || JSON.stringify(err))) + '</div>' +
        '</div>'
      );
    }

    if (steps.length > 0) {
      innerItemsHtml += ct.renderChildTimeline(steps, buildSubagentToolCardHtml, formatSubagentMarkdown);
      var diffList = subagent.diffs || trace.diffs || [];
      if (diffList && diffList.length > 0) {
        innerItemsHtml += '<div class="cr-subagent-diffs-section">';
        innerItemsHtml += '<div class="cr-subagent-block-label" style="font-size:11px;font-weight:600;color:var(--vscode-descriptionForeground,#888);margin:8px 0 4px;">File Changes &amp; Diffs (' + diffList.length + ')</div>';
        for (var df = 0; df < diffList.length; df++) {
          innerItemsHtml += buildSubagentDiffCardHtml(diffList[df]);
        }
        innerItemsHtml += '</div>';
      }
      if (err) {
        innerItemsHtml += errorBannerHtml;
      }
    } else if (err) {
      innerItemsHtml = errorBannerHtml;
    } else if (status === 'STOPPED') {
      innerItemsHtml = (
        '<div class="cr-subagent-timeline-empty" style="color:#94a3b8;">' +
          '<span style="font-size:14px;margin-right:6px;">⏹</span>' +
          '<span>Subagent execution was stopped.</span>' +
        '</div>'
      );
    } else if (status === 'FAILED') {
      innerItemsHtml = (
        '<div class="cr-subagent-timeline-empty" style="color:#f87171;">' +
          '<span style="font-size:14px;margin-right:6px;">❌</span>' +
          '<span>Subagent execution failed.</span>' +
        '</div>'
      );
    } else {
      innerItemsHtml = (
        '<div class="cr-subagent-timeline-empty">' +
          '<span class="cr-subagent-empty-dot"></span>' +
          '<span>Initializing subagent agentLoop and workspace context...</span>' +
        '</div>'
      );
    }

  var finalResponseHtml = '';
  if (finalResponseText) {
    var textToRenderChat = finalResponseText;
    if (typeof textToRenderChat === 'string' && (textToRenderChat.trim().startsWith('{') || textToRenderChat.trim().startsWith('['))) {
      try {
        var parsedChat = JSON.parse(textToRenderChat.trim());
        textToRenderChat = '```json\n' + JSON.stringify(parsedChat, null, 2) + '\n```';
      } catch (catchErr) { console.debug('[SUBAGENT_PANEL] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
    }
    var renderFnChat = (typeof window !== 'undefined' && typeof window.renderMarkdown === 'function')
      ? window.renderMarkdown
      : ((typeof window !== 'undefined' && window.MarkdownRenderer && typeof window.MarkdownRenderer.render === 'function')
        ? window.MarkdownRenderer.render
        : ((typeof globalThis !== 'undefined' && typeof globalThis.renderMarkdown === 'function')
          ? globalThis.renderMarkdown
          : (typeof renderMarkdown === 'function' ? renderMarkdown : null)));
    var renderedContent = renderFnChat
      ? renderFnChat(textToRenderChat)
      : ('<p>' + ss.escHtml(textToRenderChat) + '</p>');
    finalResponseHtml = '<div class="cr-subagent-markdown-output md-content cr-content-block">' + renderedContent + '</div>';
  }

  var tokenGaugeHtml = '';
  if (totalTokens && (totalTokens.total > 0 || totalTokens.input > 0)) {
    tokenGaugeHtml = (
      '<div class="cr-subagent-token-row">' +
        '<span class="cr-subagent-token-item"><span class="cr-token-icon-label">📊 Tokens:</span> <strong>' + (totalTokens.total || (totalTokens.input + totalTokens.output)) + '</strong></span> ' +
        '<span class="cr-subagent-token-sub">(In: ' + (totalTokens.input || 0) + ' • Out: ' + (totalTokens.output || 0) + ')</span>' +
      '</div>'
    );
  }

  return (
    '<div class="cr-subagent-chat-stream">' +
      '<div class="cr-row cr-row--user">' +
        '<div class="cr-user-bubble cr-subagent-user-bubble">' + ss.escHtml(task + (trace?.contextPrompt ? '\n\n' + trace.contextPrompt : '')) + '</div>' +
      '</div>' +
      '<div class="cr-row cr-row--bot">' +
        '<div class="cr-bot-avatar">' +
          '<img class="cr-bot-avatar-img" src="' + ss.escHtml(botAvatarSrc) + '" alt="Bot" onerror="this.outerHTML=\'<svg class=\\\'cr-icon\\\' viewBox=\\\'0 0 24 24\\\' fill=\\\'currentColor\\\'><path d=\\\'M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7H4a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM7 14v2a1 1 0 1 0 2 0v-2H7zm8 0v2a1 1 0 1 0 2 0v-2h-2zM5 20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1H5v1z\\\'/></svg>\'"/>' +
        '</div>' +
        '<div class="cr-bot-body">' +
          innerItemsHtml +
          finalResponseHtml +
          tokenGaugeHtml +
          '<div class="cr-subagent-card-footer" style="margin-top:14px;padding-top:10px;border-top:1px solid #1e293b;">' +
            '<button type="button" class="cr-subagent-view-trace-link" data-subagent-id="' + ss.escHtml(subagent.sessionId || subagent.trace?.sessionId || agentId) + '">View Subagent Traces ↗</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>'
  );
}

// Older traces can carry reasoning only on the aggregate final response.
function hasStepThinking(step) {
  return Boolean(step.llmCall?.thinking);
}
