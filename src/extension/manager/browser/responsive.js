import * as state from './cdpState.js';
import * as cp from './cdpProtocol.js';
import * as pages from './cdpPageManager.js';
import * as assertions from './evaluateBrowserAssertion.js';
import * as cr from 'node:crypto';

var busy = new WeakSet();

// CSSOM is the browser's parsed view of linked, inline and adopted stylesheets.
export function breakpoints() {
  var seen = new Set();
  var widths = new Set();
  var skipped = new Set();
  var inaccessible = 0;
  function pixels(value, unit) {
    if (unit === 'px') return value;
    if (unit !== 'em' && unit !== 'rem') return 0;
    // Media queries use the browser's initial font size, not the page root style.
    var low = 0;
    var high = 1;
    function fits(amount) { return matchMedia('(min-width: ' + amount + unit + ')').matches; }
    while (Number.isFinite(high) && fits(high)) high *= 2;
    if (!Number.isFinite(high)) return 0;
    while (low < high) {
      var mid = (low + high) / 2;
      if (mid === low || mid === high) break;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    return value * innerWidth / high;
  }
  function conditions(text) {
    if (!text || !/\bwidth\b/i.test(text)) return;
    var found = false;
    for (var expression of text.matchAll(/\([^()]*\bwidth\b[^()]*\)/gi)) {
      for (var length of expression[0].matchAll(/(\d*\.?\d+)([a-z%]+)/gi)) {
        var point = pixels(Number(length[1]), length[2].toLowerCase());
        if (!point || !Number.isFinite(point)) { skipped.add(expression[0]); continue; }
        found = true;
        var boundary = Math.round(point);
        for (var width of [boundary - 1, boundary, boundary + 1]) if (width > 0) widths.add(width);
      }
    }
    if (!found) skipped.add(text);
  }
  function visit(sheet) {
    if (!sheet || seen.has(sheet) || sheet.disabled) return;
    seen.add(sheet);
    conditions(sheet.media?.mediaText);
    var rules;
    try { rules = sheet.cssRules; }
    catch { inaccessible++; return; }
    for (var rule of rules || []) {
      if (rule.styleSheet) visit(rule.styleSheet);
      if (rule.cssRules) visit(rule);
    }
  }
  for (var sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visit(sheet);
  for (var source of document.querySelectorAll('picture source[media]')) conditions(source.media);
  function ascending(a, b) { return a - b; }
  return { widths: Array.from(widths).sort(ascending), height: innerHeight, current: innerWidth, inaccessible, unsupported: Array.from(skipped) };
}

function inspect() {
  var risks = [];
  var controls = document.querySelectorAll('button,a[href],input,textarea,select,[role=button]');
  for (var node of controls) {
    var rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(node).visibility !== 'visible') continue;
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var hit = document.elementFromPoint(x, y);
    var reason = rect.right > innerWidth || rect.left < 0 ? 'outside viewport' :
      hit && !node.contains(hit) && !hit.contains(node) ? 'center covered' :
      node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === 'hidden' ? 'possible clipping' : '';
    if (reason) risks.push({ tag: node.tagName, id: node.id, reason });
  }
  return { width: innerWidth, height: innerHeight, risks };
}

async function settle() {
  if (document.fonts) await document.fonts.ready;
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

export async function evaluate(page, fn, timeout) {
  var response = await cp.sendCdpCommand(page, 'Runtime.evaluate', {
    expression: '(' + fn.toString() + ')()', returnByValue: true, awaitPromise: true
  }, timeout || 8000);
  if (response.exceptionDetails) throw new Error('Page inspection interrupted.');
  return response.result?.value;
}

export async function* check(args, ctx) {
  var page;
  var rows = [];
  var locked = false;
  var changed = false;
  var checks = args.assertions?.length ? args.assertions : [{ kind: 'noOverflow' }];
  var sizes = args.viewports?.length ? args.viewports : [null];
  var failure = '';
  function checkActive() {
    if (ctx.signal?.stopped || ctx.signal?.aborted || ctx.signal?.signal?.aborted) throw new Error('Cancelled');
    if (page.navigation !== navigation) throw new Error('Page navigated during inspection.');
  }
  try {
    assertions.validateAssertions(checks);
    page = state.getPageStateOrThrow(args.pageId);
    var navigation = page.navigation;
    if (busy.has(page)) throw new Error('This page is already being checked.');
    busy.add(page);
    locked = true;
    checkActive();
    var discovery;
    if (!args.viewports?.length && args.discoverBreakpoints !== false) {
      discovery = await evaluate(page, breakpoints);
      for (var width of discovery.widths) {
        if (width !== discovery.current) sizes.push({ width, height: discovery.height });
      }
    }
    for (var size of sizes) {
      checkActive();
      var previousErrors = page.errorCount;
      var previousRequests = new Set(page.failedRequests);
      if (size) {
        if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width <= 0 || size.height <= 0 ||
            size.width * size.height > 16777216) throw new Error('Use positive dimensions within the 16 megapixel capture budget.');
        changed = true;
        await cp.sendCdpCommand(page, 'Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
      }
      await evaluate(page, settle);
      var layout = await evaluate(page, inspect);
      if (!layout || size && (layout.width !== size.width || layout.height !== size.height)) throw new Error('Requested viewport unavailable.');
      checkActive();
      var data = await pages.readPageContent(page.id, true);
      if (!data.pageId) throw new Error('Page closed.');
      var evidence = assertions.evaluate({ ...data, backend: 'cdp' }, checks);
      var row = { ...layout, status: evidence.status, checks: evidence.checks };
      if (args.screenshots) row.image = (await pages.captureScreenshot(false, page.id, ctx.sessionId)).filePath;
      checkActive();
      row.newConsoleErrors = Math.max(0, page.errorCount - previousErrors);
      row.failedRequests = [];
      for (var request of page.failedRequests || []) {
        if (!previousRequests.has(request)) row.failedRequests.push({ status: request.status, type: request.type });
      }
      rows.push(row);
    }
  } catch (error) { failure = error.message; }
  finally {
    if (locked) {
      try { if (changed) await cp.sendCdpCommand(page, 'Emulation.clearDeviceMetricsOverride', {}); }
      catch (error) { failure = 'Viewport restoration failed. ' + error.message; }
      busy.delete(page);
    }
  }
  var cancelled = failure === 'Cancelled';
  var status = failure ? 'unavailable' : 'passed';
  var all = [];
  for (var viewport of rows) {
    if (viewport.status === 'failed' || status === 'passed') status = viewport.status;
    all.push(...viewport.checks);
  }
  var id = cr.createHash('sha256').update(JSON.stringify([page?.id, navigation, sizes, checks])).digest('hex');
  var browserAssertion = { id, backend: 'cdp', status, passed: status === 'passed', checks: all, viewports: rows, discovery };
  yield { type: 'tool_result', tool: 'check_responsive_layout', browserAssertion, success: browserAssertion.passed,
    cancelled, message: failure || 'Viewport checks ' + status + '. Layout risks require review.',
    content: JSON.stringify(discovery ? { discovery, viewports: rows } : rows) };
}

export var descriptor = { name: 'check_responsive_layout', handler: check, category: 'browser', dangerous: true,
  description: 'Check responsive layout at requested CSS viewports in a separate CodeRun CDP page. Defaults to current viewport and adjacent CSS breakpoint widths, with noOverflow. Explicit sizes override discovery. Restores sizing. Optional screenshots.',
  parameters: { discoverBreakpoints: { type: 'boolean' }, pageId: { type: 'string' }, screenshots: { type: 'boolean' },
    viewports: { type: 'array', items: { type: 'object', properties: { width: { type: 'integer' }, height: { type: 'integer' } }, required: ['width','height'] } },
    assertions: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' }, expected: { type: 'string' }, element: { type: 'string' } }, required: ['kind'] } } }, required: [] };
