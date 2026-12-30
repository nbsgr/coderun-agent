// cdpPageManager.js
// Manages CDP page opening, navigation, DOM content extraction, screenshots, and dialogs.
// Pure functions, traditional function declarations only.

import fs from 'fs';
import os from 'os';
import path from 'path';
import * as mm from '../../media/mediaManager.js';
import * as cs from './cdpState.js';
import * as cp from './cdpProtocol.js';
import * as cl from './cdpLifecycle.js';

// ==========================================
// CDP PAGE NAVIGATION, READING & SCREENSHOTS
// ==========================================

export async function openPage(url, forceNew, options) {
  options = options || {};
  var requestedUrl = url ? String(url).trim() : '';
  if (requestedUrl && !cs.isAllowedBrowserUrl(requestedUrl)) {
    throw new Error('Unsupported browser URL scheme. Only http://, https://, file://, or about:blank are supported.');
  }

  var state = cs.getCdpState();
  var port = await cl.ensureBrowserRunning(options.headless !== false);
  var shouldForceNew = Boolean(forceNew);
  var pageState = null;

  if (!shouldForceNew && state.activePageId && state.pages[state.activePageId]) {
    pageState = state.pages[state.activePageId];
  } else {
    var existingTargets = await cp.listPageTargets(port);
    if (!shouldForceNew && existingTargets.length > 0) {
      pageState = await cp.attachTarget(existingTargets[0]);
    } else {
      var created = await cp.createTarget(port, requestedUrl || 'about:blank');
      pageState = await cp.attachTarget(created);
    }
  }

  if (requestedUrl && requestedUrl !== pageState.url) {
    pageState.consoleLogs = [];
    await cp.sendCdpCommand(pageState, 'Page.navigate', { url: requestedUrl }, 15000);
    await cp.waitForPageReady(pageState, 6000);
  } else {
    await cp.waitForPageReady(pageState, 3000);
  }

  var readSummary = await readPageContent(pageState.id, true, 35);
  return {
    status: 200,
    url: pageState.url || requestedUrl || 'about:blank',
    title: pageState.title || pageState.url || 'Integrated Browser',
    pageId: pageState.id,
    summary: readSummary ? readSummary.bodyText : '',
    message: 'Connected to CDP browser page (' + (pageState.url || 'about:blank') + ').'
  };
}

export async function navigate(url, options) {
  options = options || {};
  var pageState = cs.getPageStateOrThrow(options.pageId);
  var navType = options.type || 'url';

  if (navType === 'back') {
    await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'window.history.back()', returnByValue: true });
    await cp.waitForPageReady(pageState, 4000);
  } else if (navType === 'forward') {
    await cp.sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'window.history.forward()', returnByValue: true });
    await cp.waitForPageReady(pageState, 4000);
  } else if (navType === 'reload') {
    await cp.sendCdpCommand(pageState, 'Page.reload', { ignoreCache: false });
    await cp.waitForPageReady(pageState, 5000);
  } else {
    if (!cs.isAllowedBrowserUrl(url)) {
      throw new Error('Unsupported navigation URL: ' + url);
    }
    pageState.consoleLogs = [];
    await cp.sendCdpCommand(pageState, 'Page.navigate', { url: url }, 15000);
    await cp.waitForPageReady(pageState, 6000);
  }

  return {
    status: 200,
    url: pageState.url,
    title: pageState.title,
    pageId: pageState.id,
    result: 'Navigated to ' + pageState.url
  };
}

export async function readPageContent(pageId, includeConsole, maxElements) {
  if (typeof pageId === 'boolean') {
    maxElements = includeConsole;
    includeConsole = pageId;
    pageId = null;
  }

  var state = cs.getCdpState();
  var targetId = pageId || state.activePageId;
  if (!targetId || !state.pages[targetId]) {
    return {
      title: 'Integrated Browser',
      url: 'about:blank',
      pageId: null,
      elements: [],
      bodyText: 'No browser page is open yet. Call openBrowserPage first.',
      consoleLogs: []
    };
  }

  var pageState = state.pages[targetId];
  var parsedMax = Number(maxElements);
  var limit = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.min(Math.floor(parsedMax), 500) : 50;
  var script = '(function(){' +
    'var maxN=' + Number(limit) + ';' +
    'var nodes=document.querySelectorAll("a,button,input,select,textarea,[role=button],[role=link]");' +
    'var elems=[];' +
    'for(var i=0;i<nodes.length&&elems.length<maxN;i++){' +
      'var el=nodes[i];' +
      'var refId="elem_"+(elems.length+1);' +
      'el.setAttribute("data-coderun-ref",refId);' +
      'var rect=el.getBoundingClientRect(),style=getComputedStyle(el);' +
      'elems.push({' +
        'visible:rect.width>0&&rect.height>0&&style.visibility==="visible"&&Number(style.opacity)>0,' +
        'enabled:!el.matches(":disabled")&&!el.closest("[aria-disabled=true],[inert]"),' +
        'value:el.type!=="password"&&el.type!=="hidden"&&typeof el.value==="string"&&el.value.length<=512?el.value:null,' +
        'refId:refId,' +
        'tag:el.tagName.toLowerCase(),' +
        'type:el.getAttribute("type")||"",' +
        'id:el.id||null,' +
        'text:(el.innerText||el.getAttribute("aria-label")||el.getAttribute("placeholder")||"").trim().slice(0,120)' +
      '});' +
    '}' +
    'var text=(document.body&&document.body.innerText?document.body.innerText:"").trim();' +
    'return JSON.stringify({title:document.title||"",url:window.location.href||"",bodyText:text.slice(0,4000),elements:elems,' +
      'viewport:document.documentElement.clientWidth,contentWidth:document.documentElement.scrollWidth,' +
      'truncated:text.length>4000,moreElements:nodes.length>elems.length});' +
  '})()';

  var evalRes = await cp.sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: script,
    returnByValue: true
  }, 8000);

  var parsed = evalRes && evalRes.result && evalRes.result.value ? cs.safeJsonParse(evalRes.result.value, {}) : {};
  pageState.title = parsed.title || pageState.title;
  pageState.url = parsed.url || pageState.url;

  return {
    title: pageState.title || pageState.url || 'Integrated Browser',
    url: pageState.url || 'about:blank',
    pageId: pageState.id,
    elements: Array.isArray(parsed.elements) ? parsed.elements : [],
    observedTitle: parsed.title,
    observedUrl: parsed.url,
    truncated: parsed.truncated,
    moreElements: parsed.moreElements,
    viewport: parsed.viewport,
    contentWidth: parsed.contentWidth,
    errorCount: pageState.errorCount,
    failedRequests: pageState.networkEnabled ? pageState.failedRequests.slice() : undefined,
    bodyText: parsed.bodyText || '',
    consoleLogs: includeConsole !== false ? pageState.consoleLogs.slice(-20) : []
  };
}

export async function captureScreenshot(fullPage, pageId, sessionId) {
  var pageState = cs.getPageStateOrThrow(pageId);
  var shotParams = { format: 'png' };

  if (fullPage) {
    try {
      var metrics = await cp.sendCdpCommand(pageState, 'Page.getLayoutMetrics', {});
      var csSize = metrics && (metrics.contentSize || metrics.cssContentSize);
      if (csSize && csSize.width > 0 && csSize.height > 0) {
        shotParams.clip = {
          x: 0,
          y: 0,
          width: Math.ceil(csSize.width),
          height: Math.ceil(csSize.height),
          scale: 1
        };
        shotParams.captureBeyondViewport = true;
      }
    } catch (metricErr) {
      console.debug('[CDP BROWSER] Layout metrics fallback:', metricErr ? metricErr.message : metricErr);
    }
  }

  var shotRes = await cp.sendCdpCommand(pageState, 'Page.captureScreenshot', shotParams, 15000);
  if (!shotRes || !shotRes.data) {
    throw new Error('CDP Page.captureScreenshot returned empty image data.');
  }

  var saved = await mm.saveMediaFromDataOrUrl(null, sessionId || 'browser', 'data:image/png;base64,' + shotRes.data, 'png');
  var outPath = saved && saved.filePath ? saved.filePath : '';
  if (!outPath) {
    var fallbackName = 'coderun_browser_' + Date.now() + '.png';
    outPath = path.join(os.tmpdir(), fallbackName);
    await fs.promises.writeFile(outPath, Buffer.from(shotRes.data, 'base64'));
  }

  return {
    status: 200,
    filePath: outPath,
    filename: path.basename(outPath),
    url: pageState.url,
    message: 'Screenshot captured via CDP browser: ' + outPath
  };
}

export async function handleDialogAction(action, promptText, pageId) {
  var pageState = cs.getPageStateOrThrow(pageId);
  var accept = String(action || 'accept').toLowerCase() !== 'dismiss';
  await cp.sendCdpCommand(pageState, 'Page.handleJavaScriptDialog', {
    accept: accept,
    promptText: promptText || ''
  }, 5000);
  pageState.pendingDialog = null;
  return { status: 200, action: accept ? 'accept' : 'dismiss', message: 'Dialog ' + (accept ? 'accepted' : 'dismissed') };
}

// List open pages tracked or visible in the active CDP browser session
export async function listPages() {
  var state = cs.getCdpState();
  var pages = [];
  if (state.browserProc && state.debugPort) {
    try {
      var targets = await cp.listPageTargets(state.debugPort);
      for (var i = 0; i < targets.length; i++) {
        var t = targets[i];
        pages.push({
          id: t.id,
          title: t.title || 'CDP Browser Page',
          url: t.url || 'about:blank',
          isActive: Boolean(state.activePageId && state.activePageId === t.id),
          isVisible: true
        });
      }
      return {
        backend: 'cdp',
        pages: pages,
        activePageId: state.activePageId || (pages[0] ? pages[0].id : null),
        hasUnshared: false,
        noPagesOpen: pages.length === 0
      };
    } catch (listErr) {
      console.warn('[CDP BROWSER] Failed listing CDP page targets:', listErr ? listErr.message : listErr);
    }
  }
  var knownIds = Object.keys(state.pages || {});
  for (var ki = 0; ki < knownIds.length; ki++) {
    var ps = state.pages[knownIds[ki]];
    if (!ps) continue;
    pages.push({
      id: ps.id,
      title: ps.title || 'CDP Browser Page',
      url: ps.url || 'about:blank',
      isActive: Boolean(state.activePageId === ps.id),
      isVisible: true
    });
  }
  return {
    backend: 'cdp',
    pages: pages,
    activePageId: state.activePageId || null,
    hasUnshared: false,
    noPagesOpen: pages.length === 0
  };
}
