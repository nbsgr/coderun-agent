// ==========================================
// PERSISTENT EXECUTION REPORT RENDERER
// ==========================================

// Append a child element with a report-scoped class name and optional plain text.
function add(parent, tag, name, text) {
  var element = document.createElement(tag);
  element.className = 'cr-report-' + name;
  if (text !== undefined && text !== null && text !== '') element.textContent = String(text);
  parent.appendChild(element);
  return element;
}

// Format snake_case identifiers into readable labels.
function label(value) {
  var text = String(value || 'unavailable').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function markdown(evidence) {
  var lines = ['# Walkthrough · ' + label(evidence.taskStatus), ''];
  function plain(value) { return String(value || '').replace(/[\r\n]+/g, ' ').replace(/[<>\[\]*_`\\]/g, '\\// Map checklist'); }
  for (var item of evidence.items || []) lines.push('- [' + (item.status === 'completed' ? 'x' : ' ') + '] ' + plain(item.description) + ' · ' + label(item.status));
  if (evidence.modifiedFiles?.length) {
    lines.push('', '## Changed files');
    for (var file of evidence.modifiedFiles) lines.push('- ' + plain(file));
  }
  if (evidence.launch) lines.push('', '## Observed launch', plain(evidence.launch.command), plain(evidence.launch.url) + ' · HTTP ' + evidence.launch.httpStatus);
  lines.push('', '## Verification');
  for (var check of evidence.verification?.checks || []) {
    lines.push('- ' + label(check.kind) + ' · ' + label(check.status) + (check.exitCode != null ? ' · exit ' + check.exitCode : ''));
    for (var earlier of check.earlier || []) {
      for (var shot of earlier.shots || []) lines.push('  - Earlier attempt ' + earlier.attempt + ' · ' + shot.width + ' × ' + shot.height + ' · ' + plain(shot.image));
    }
    for (var size of check.viewports || []) {
      lines.push('  - ' + size.width + ' × ' + size.height + ' · ' + (check.stale ? 'stale' : size.status));
      if (size.newConsoleErrors || size.failedRequests?.length) lines.push('    - New console errors ' + size.newConsoleErrors + ' · failed requests ' + size.failedRequests.length);
      for (var risk of size.risks || []) lines.push('    - ' + plain(risk.tag) + ' ' + plain(risk.reason));
      if (size.image) lines.push('    - Screenshot ' + plain(size.image));
    }
  }
  if (!evidence.verification?.checks?.length) lines.push('No checks recorded.');
  return lines.join('\n');
}

// Map checklist item statuses to report visual tones.
function tone(status) {
  if (['failed', 'blocked', 'exhausted'].includes(status)) return 'error';
  if (['completed', 'passed'].includes(status)) return 'ok';
  return 'warning';
}

// Format integer counts with locale separators.
function count(number) {
  return Number(number || 0).toLocaleString();
}

// Collapse any tool execution status strictly into passed or failed.
function normalizeToolStatus(status) {
  var raw = String(status || '').toLowerCase();
  if (raw === 'passed' || raw === 'succeeded' || raw === 'completed' || raw === 'success') {
    return 'passed';
  }
  return 'failed';
}

// Resolve ordered tool entries from persisted evidence or history fallback.
function resolveToolCalls(evidence, options) {
  if (evidence && Array.isArray(evidence.toolCalls)) return evidence.toolCalls;
  if (options && Array.isArray(options.toolCalls)) return options.toolCalls;
  return [];
}

// Render the persistent tools summary section first in the execution report.
function renderToolsSection(details, toolCalls) {
  var section = add(details, 'div', 'section');
  add(section, 'div', 'label', 'Tools · ' + count(toolCalls.length));
  if (!toolCalls.length) {
    add(section, 'div', 'empty', 'No tools called');
    return;
  }
  var list = add(section, 'div', 'tools-list');
  for (var i = 0; i < toolCalls.length; i++) {
    var entry = toolCalls[i] || {};
    var status = normalizeToolStatus(entry.status);
    var statusLabel = status === 'passed' ? 'Passed' : 'Failed';
    var row = add(list, 'div', 'row');
    add(row, 'span', 'badge cr-report-' + tone(status), statusLabel);
    add(row, 'span', 'description', entry.name || entry.toolName || 'tool');
  }
}

// Render the checklist section whenever checklist items exist for this loop.
function renderChecklistSection(details, items) {
  if (!Array.isArray(items) || !items.length) return;
  var section = add(details, 'div', 'section');
  var completed = 0;
  for (var i = 0; i < items.length; i++) {
    if (items[i] && items[i].status === 'completed') completed++;
  }
  add(section, 'div', 'label', 'Checklist · ' + completed + '/' + items.length);
  for (var j = 0; j < items.length; j++) {
    var step = items[j];
    var row = add(section, 'div', 'row');
    var mark = step.status === 'completed' ? '✓' : step.status === 'failed' ? '×' : '○';
    var icon = add(row, 'span', 'mark cr-report-' + tone(step.status), mark);
    icon.title = label(step.status);
    add(row, 'span', 'description', step.description);
  }
}

// Render the usage section persistently for every agent loop.
function renderUsageSection(details, evidence) {
  var section = add(details, 'div', 'section');
  add(section, 'div', 'label', 'Usage');
  var hasTotals = evidence.requests !== undefined || evidence.tokens !== undefined;
  if (hasTotals) {
    add(section, 'div', 'totals', count(evidence.requests) + ' requests · ' + count(evidence.tokens) + ' tokens (reported or estimated)');
  } else {
    add(section, 'div', 'empty', 'No usage recorded');
  }
  if (evidence.estimatedInput) {
    var breakdown = add(section, 'details', 'usage');
    add(breakdown, 'summary', 'toggle', 'Latest input estimate');
    var entries = Object.entries(evidence.estimatedInput);
    for (var i = 0; i < entries.length; i++) {
      var key = entries[i][0];
      var value = entries[i][1];
      var metric = add(breakdown, 'div', 'metric');
      add(metric, 'span', 'description', key === 'mcp' ? 'MCP' : label(key));
      add(metric, 'span', 'value', count(value));
    }
  }
}

// The preparation row belongs to a single live reply. Never persist it.
export function prepare(body) {
  if (!body || body.querySelector('.cr-report-loading') || body.querySelector('.cr-execution-report')) return;
  var row = add(body, 'div', 'loading');
  row.dataset.started = String(Date.now());
  row.setAttribute('role', 'status');
  row.setAttribute('aria-busy', 'true');
  add(row, 'span', 'spinner').setAttribute('aria-hidden', 'true');
  add(row, 'span', 'title', 'Preparing execution report…');
}

export function clearPreparation(body) {
  var row = body?.querySelector?.('.cr-report-loading');
  if (!row) return 0;
  var elapsed = Date.now() - Number(row.dataset.started);
  row.remove();
  return elapsed;
}

// Render the execution report for every agent loop without overall verification failure badges.
function screenshot(parent, viewport) {
  if (!viewport.preview || viewport.preview === viewport.image) return;
  var shot = add(parent, 'img', 'screenshot');
  shot.alt = 'Screenshot ' + viewport.width + ' × ' + viewport.height;
  function unavailable() { shot.replaceWith(document.createTextNode('Screenshot unavailable')); }
  shot.onerror = unavailable;
  shot.loading = 'lazy';
  shot.src = viewport.preview;
}

export function render(body, evidence, responses, options) {
  var elapsed = clearPreparation(body);
  if (!body || !evidence || body.querySelector('.cr-execution-report')) return;
  var toolCalls = resolveToolCalls(evidence, options);
  var details = document.createElement('details');
  details.className = 'cr-execution-report';
  var title = add(details, 'summary', 'heading');
  add(title, 'span', 'title', 'Execution report');
  var toolCountText = toolCalls.length === 1 ? '1 tool' : count(toolCalls.length) + ' tools';
  add(title, 'span', 'badge cr-report-neutral', toolCountText);
  if (options?.live) {
    // Fast commits can finish before the first paint. Complete the spinner
    // visually without delaying the report, saving, or the next turn.
    details.className += ' cr-report-live';
    var remaining = Math.max(0, 360 - elapsed);
    if (remaining) {
      details.style.setProperty?.('--cr-report-wait', remaining + 'ms');
      add(title, 'span', 'spinner').setAttribute('aria-hidden', 'true');
    }
  }
  if (evidence.limitReason) {
    add(details, 'div', 'issue', evidence.limitReason);
  }
  for (var finding of evidence.reviewFindings || []) add(details, 'div', 'issue', String(finding));
  for (var missing of evidence.missing || []) add(details, 'div', 'issue', String(missing));
  for (var failure of evidence.unresolved || []) {
    var reason = failure.unknownOutcome ? 'Outcome unknown' : failure.denied ? 'Denied' : 'Unresolved';
    add(details, 'div', 'issue', reason + ' · ' + failure.tool + (failure.filePath ? ' · ' + failure.filePath : ''));
  }
  renderToolsSection(details, toolCalls);
  renderChecklistSection(details, evidence.items);
  renderUsageSection(details, evidence);
  if (evidence.learn) {
    var help = add(details, 'details', 'guide');
    add(help, 'summary', 'heading', 'Explain this report');
    add(help, 'div', 'issue', 'Passed means the recorded check succeeded. Stale means a later change needs a fresh check. Unavailable means the check could not run. Review failed checks before relying on the result.');
  }
  if (evidence.verification?.checks?.length || evidence.modifiedFiles?.length || evidence.launch) {
    var walkthrough = add(details, 'details', 'cr-walkthrough', '');
    add(walkthrough, 'summary', 'heading', 'Walkthrough · ' + label(evidence.taskStatus || 'unknown'));
    if (evidence.launch) add(walkthrough, 'div', 'issue', 'Observed launch · ' + (evidence.launch.command || '') + ' ' + evidence.launch.url + ' · HTTP ' + evidence.launch.httpStatus);
    for (var path of evidence.modifiedFiles || []) add(walkthrough, 'div', 'issue', path);
    if (!evidence.verification?.checks?.length) add(walkthrough, 'div', 'issue', 'No checks recorded.');
    for (var check of evidence.verification?.checks || []) {
      add(walkthrough, 'div', 'issue', label(check.kind) + ' · ' + label(check.status) + (check.exitCode != null ? ' · exit ' + check.exitCode : ''));
      for (var prior of check.earlier || []) {
        add(walkthrough, 'div', 'issue', 'Earlier attempt ' + prior.attempt + ' · historical');
        for (var image of prior.shots || []) screenshot(walkthrough, image);
      }
      for (var viewport of check.viewports || []) {
        add(walkthrough, 'div', 'issue', viewport.width + ' × ' + viewport.height + ' · ' + (check.stale ? 'stale' : viewport.status) +
          ' · ' + (viewport.risks || []).length + ' potential layout issues');
        if (viewport.newConsoleErrors || viewport.failedRequests?.length) add(walkthrough, 'div', 'issue', 'New console errors ' + viewport.newConsoleErrors + ' · failed requests ' + viewport.failedRequests.length);
        for (var risk of viewport.risks || []) add(walkthrough, 'div', 'issue', risk.tag + ' · ' + risk.reason);
        if (viewport.image) add(walkthrough, 'div', 'issue', viewport.image);
        screenshot(walkthrough, viewport);
      }
    }
    async function copyReport() {
      try {
        await navigator.clipboard.writeText(markdown(evidence));
        copy.textContent = 'Copied Markdown';
      } catch {
        add(walkthrough, 'pre', 'issue', markdown(evidence));
        copy.remove();
      }
    }
    var copy = add(walkthrough, 'button', 'cr-btn', 'Copy walkthrough');
    copy.onclick = copyReport;
  }
  body.appendChild(details);
}
