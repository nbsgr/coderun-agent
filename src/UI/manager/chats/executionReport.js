// ==========================================
// DISPLAY THE SAME EVIDENCE AFTER RELOAD
// ==========================================
function add(parent, tag, name, text) {
  var element = document.createElement(tag);
  element.className = 'cr-report-' + name;
  if (text) element.textContent = text;
  parent.appendChild(element);
  return element;
}

function label(value) {
  var text = String(value || 'unavailable').replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function tone(status) {
  if (['failed', 'verification_failed', 'blocked', 'exhausted'].includes(status)) return 'error';
  if (['completed', 'passed'].includes(status)) return 'ok';
  return 'warning';
}

function count(number) {
  return Number(number || 0).toLocaleString();
}

function checkRow(parent, status, text) {
  var row = add(parent, 'div', 'row');
  add(row, 'span', 'badge cr-report-' + tone(status), label(status));
  add(row, 'span', 'description', text);
}

export function render(body, evidence) {
  if (!body || !evidence?.taskStatus || body.querySelector('.cr-execution-report')) return;
  if (evidence.verified && !evidence.modifiedFilesCount && !evidence.items?.length && !evidence.verification?.executed) return;
  var details = document.createElement('details');
  details.className = 'cr-execution-report';
  var title = add(details, 'summary', 'heading');
  add(title, 'span', 'title', 'Execution report');
  add(title, 'span', 'badge cr-report-' + tone(evidence.taskStatus), label(evidence.taskStatus));
  var issues = [];
  if (evidence.limitReason) issues.push(evidence.limitReason);
  for (var failure of evidence.unresolved || []) {
    var reason = failure.denied ? 'Denied' : failure.unknownOutcome ? 'Outcome unknown' : 'Unresolved';
    issues.push(reason + ' · ' + label(failure.tool) + ' · ' + (failure.filePath || failure.callId || ''));
  }
  if (evidence.activeChildren) issues.push('Delegated work still active');
  issues.push(...(evidence.missing || []));
  for (var issue of issues) add(details, 'div', 'issue', issue);
  var checks = add(details, 'div', 'section');
  add(checks, 'div', 'label', 'Checks');
  checkRow(checks, evidence.reviewStatus, 'Code review');
  for (var check of evidence.verification?.checks || []) {
    checkRow(checks, check.status, label(check.kind) + (check.attempt ? ' · Attempt ' + check.attempt : ''));
  }
  if (evidence.items?.length) {
    var tasks = add(details, 'div', 'section');
    var completed = 0;
    for (var item of evidence.items) {
      if (item.status === 'completed') completed++;
    }
    add(tasks, 'div', 'label', 'Checklist · ' + completed + '/' + evidence.items.length);
    for (var step of evidence.items) {
      var row = add(tasks, 'div', 'row');
      var mark = step.status === 'completed' ? '✓' : step.status === 'failed' ? '×' : '○';
      var icon = add(row, 'span', 'mark cr-report-' + tone(step.status), mark);
      icon.title = label(step.status);
      add(row, 'span', 'description', step.description);
    }
  }
  if (evidence.requests || evidence.estimatedInput) {
    var usage = add(details, 'div', 'section');
    add(usage, 'div', 'label', 'Usage');
    if (evidence.requests) add(usage, 'div', 'totals', count(evidence.requests) + ' requests · ' + count(evidence.tokens) + ' tokens (reported or estimated)');
    if (evidence.estimatedInput) {
      var breakdown = add(usage, 'details', 'usage');
      add(breakdown, 'summary', 'toggle', 'Latest input estimate');
      for (var [key, value] of Object.entries(evidence.estimatedInput)) {
        var metric = add(breakdown, 'div', 'metric');
        add(metric, 'span', 'description', key === 'mcp' ? 'MCP' : label(key));
        add(metric, 'span', 'value', count(value));
      }
    }
  }
  body.appendChild(details);
}
