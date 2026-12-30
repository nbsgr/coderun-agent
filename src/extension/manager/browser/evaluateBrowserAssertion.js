import { createHash } from 'node:crypto';

var kinds = new Set(['text', 'url', 'title', 'visible', 'enabled', 'value', 'noOverflow', 'noErrors', 'noFailedRequests']);

export function validateAssertions(assertions) {
  if (assertions === undefined) return;
  if (!Array.isArray(assertions) || !assertions.length || assertions.length > 12) throw new Error('Provide 1 to 12 browser assertions.');
  for (var check of assertions) {
    if (!kinds.has(check?.kind)) throw new Error('Unsupported browser assertion kind.');
    if (['text', 'url', 'title', 'value'].includes(check.kind) &&
       (typeof check.expected !== 'string' || check.expected.length > 512 || (check.kind !== 'value' && !check.expected.trim()))) {
      throw new Error('Provide expected text up to 512 characters.');
    }
    if (['visible', 'enabled', 'value'].includes(check.kind) &&
        (typeof check.element !== 'string' || !check.element.trim() || check.element.length > 256)) {
      throw new Error('Provide the element ID or ref from readPage.');
    }
  }
}

function observe(data, check) {
  if (data.backend !== 'cdp' && data.backend !== 'vscodeLm') return null;
  if (data.backend === 'cdp' && (!data.pageId || !data.observedUrl)) return null;
  if (check.kind === 'title') return data.observedTitle ? data.observedTitle === check.expected : null;
  if (check.kind === 'url') return data.observedUrl ? data.observedUrl === check.expected : null;
  if (check.kind === 'text') {
    var body = String(data.bodyText || '');
    if (data.backend === 'vscodeLm') body = body.replace(/^(?:Page Title|Title|URL|Page ID):.*$/gim, '');
    if (body.includes(check.expected)) return true;
    return data.truncated ? null : false;
  }
  if (data.backend !== 'cdp') return null;
  if (check.kind === 'noOverflow') return data.viewport > 0 && data.contentWidth > 0 ? data.contentWidth <= data.viewport : null;
  if (check.kind === 'noFailedRequests') return data.failedRequests ? data.failedRequests.length === 0 : null;
  if (check.kind === 'noErrors') return Number.isInteger(data.errorCount) ? data.errorCount === 0 : null;
  var target;
  for (var element of data.elements || []) {
    if (element.id === check.element || element.refId === check.element) {
      if (target) return null;
      target = element;
    }
  }
  if (!target) return data.moreElements ? null : false;
  if (check.kind === 'value') return typeof target.value === 'string' ? target.value === check.expected : null;
  return target[check.kind] ?? null;
}

export function evaluate(data, assertions) {
  validateAssertions(assertions);
  var checks = [];
  var keys = [];
  var status = 'passed';
  for (var check of assertions) {
    var value = observe(data, check);
    var outcome = value === true ? 'passed' : value === false ? 'failed' : 'unavailable';
    checks.push({ kind: check.kind, status: outcome });
    keys.push(JSON.stringify([check.kind, check.element, check.expected]));
    if (outcome === 'failed' || status === 'passed') status = outcome;
  }
  var pageId = data.pageId || null;
  // Only these diagnostics require CDP. A truncated snapshot or a missing
  // element is still inconclusive even when another assertion passed.
  if (data.backend === 'vscodeLm' && pageId && status === 'unavailable') {
    var observed = false;
    var diagnosticsOnly = true;
    for (var item of checks) {
      if (item.status === 'passed') observed = true;
      else if (!['noOverflow', 'noErrors', 'noFailedRequests'].includes(item.kind)) diagnosticsOnly = false;
    }
    if (observed && diagnosticsOnly) status = 'partial';
  }
  var id = createHash('sha256').update(JSON.stringify([pageId, keys.sort()])).digest('hex').slice(0, 24);
  return { id, pageId, backend: data.backend || 'unavailable', checks, status, passed: status === 'passed' };
}

export function describe(data, assertion) {
  var lines = [];
  if (data.backend === 'vscodeLm') lines.push('VS Code snapshot supports text, title and URL. Layout, console and network diagnostics require CDP. Report unavailable checks explicitly.');
  if (assertion) {
    lines.push('Browser assertions ' + assertion.status);
    var index = 0;
    for (var check of assertion.checks) lines.push(++index + '. ' + check.kind + ' ' + check.status);
  }
  if (data.backend === 'http') lines.push('HTTP source only. Rendering and interactions remain unverified.');
  if (data.viewport) lines.push('Viewport ' + data.viewport + 'px, document ' + data.contentWidth + 'px.');
  if (Number.isInteger(data.errorCount)) lines.push('Observed console errors and exceptions: ' + data.errorCount);
  if (data.failedRequests) {
    lines.push('Observed request failures (up to 30): ' + data.failedRequests.length);
    for (var request of data.failedRequests.slice(-5)) lines.push('  ' + request.type + ' ' + request.status);
  }
  if (data.truncated || data.moreElements) lines.push('Snapshot truncated. Some content may be missing.');
  return lines.length ? lines.join('\n') + '\n' : '';
}
