// cdpBrowserManager.js — Zero-Dependency Chrome DevTools Protocol (CDP) Browser Manager
// Drives system Chromium (Chrome/Edge/Brave) directly without calling vscode.lm.invokeTool,
// avoiding VS Code modal confirmation dialogs while enforcing CodeRun Layer 1 permissions.
// Pure functions, traditional function declarations only. Zero arrow functions, zero classes.

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import vm from 'vm';
import { detectSystemBrowser } from '../mcp/mcpManager.js';
import * as mediaManager from '../media/mediaManager.js';

var _browserProc = null;
var _browserPort = 0;
var _tempUserDir = null;
var _pages = {};
var _activePageId = null;

function sleep(ms) {
  function sleepPromise(resolve) {
    function onTimer() {
      resolve();
    }
    setTimeout(onTimer, ms);
  }
  return new Promise(sleepPromise);
}

function findFreePort() {
  function portPromise(resolve, reject) {
    var server = net.createServer();
    function onListening() {
      var addr = server.address();
      var chosenPort = addr && typeof addr === 'object' ? addr.port : 9338;
      server.close(function onClosed() {
        resolve(chosenPort);
      });
    }
    function onError(err) {
      reject(err);
    }
    server.on('error', onError);
    server.listen(0, '127.0.0.1', onListening);
  }
  return new Promise(portPromise);
}

function safeJsonParse(rawStr, fallback) {
  if (!rawStr || typeof rawStr !== 'string') return fallback;
  try {
    return JSON.parse(rawStr);
  } catch (err) {
    console.debug('[CDP BROWSER] JSON parse fallback:', err ? err.message : err);
    return fallback;
  }
}

export function isAllowedBrowserUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  var trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === 'about:blank') return true;
  var lower = trimmed.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('file://');
}

export function getActivePageId() {
  return _activePageId;
}

export function getCurrentUrl() {
  if (_activePageId && _pages[_activePageId]) {
    return _pages[_activePageId].url || '';
  }
  return '';
}

export function isBrowserOpen() {
  return Boolean(_activePageId && _pages[_activePageId] && _browserProc);
}

async function isPortResponsive(port) {
  if (!port) return false;
  try {
    var res = await fetch('http://127.0.0.1:' + port + '/json/version');
    return Boolean(res && res.ok);
  } catch (err) {
    console.debug('[CDP BROWSER] Port check failed:', err ? err.message : err);
    return false;
  }
}

async function ensureBrowserRunning(headless) {
  if (_browserProc && _browserPort && await isPortResponsive(_browserPort)) {
    return _browserPort;
  }

  await disposeBrowser();

  var browserPath = detectSystemBrowser();
  if (!browserPath) {
    throw new Error('No compatible Chromium browser (Chrome, Edge, or Brave) was found on your system.');
  }

  var port = await findFreePort();
  var userDir = path.join(os.tmpdir(), 'coderun_cdp_browser_' + Date.now());
  fs.mkdirSync(userDir, { recursive: true });
  _tempUserDir = userDir;

  var args = [
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + userDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-popup-blocking',
    '--window-size=1280,800'
  ];

  if (headless !== false) {
    args.push('--headless=new');
    args.push('--disable-gpu');
  }
  args.push('about:blank');

  var proc = spawn(browserPath, args, { stdio: 'ignore' });
  _browserProc = proc;
  _browserPort = port;

  proc.on('exit', function onBrowserExit() {
    if (_browserProc === proc) {
      _browserProc = null;
      _browserPort = 0;
      _pages = {};
      _activePageId = null;
    }
    if (dirToCleanOnExit && _tempUserDir !== dirToCleanOnExit) {
      try {
        fs.rmSync(dirToCleanOnExit, { recursive: true, force: true });
      } catch (rmErr) {
        console.debug('[CDP BROWSER] Deferred temp dir cleanup notice:', rmErr ? rmErr.message : rmErr);
      }
    }
  });
  var dirToCleanOnExit = userDir;

  var ready = false;
  for (var i = 0; i < 30; i++) {
    if (!_browserProc) break;
    await sleep(200);
    if (await isPortResponsive(port)) {
      ready = true;
      break;
    }
  }

  if (!ready) {
    await disposeBrowser();
    throw new Error('Failed to start Chromium CDP browser session on port ' + port);
  }

  return port;
}

function sendCdpCommand(pageState, method, params, timeoutMs) {
  if (!pageState || !pageState.ws || pageState.ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error('CDP page WebSocket is not connected.'));
  }

  var id = ++pageState.nextCmdId;
  var limit = timeoutMs || 15000;

  function cmdPromise(resolve, reject) {
    var timer = setTimeout(function onCdpTimeout() {
      if (pageState.pendingCmds[id]) {
        delete pageState.pendingCmds[id];
        reject(new Error('CDP command timed out: ' + method));
      }
    }, limit);

    pageState.pendingCmds[id] = {
      resolve: resolve,
      reject: reject,
      timer: timer
    };

    try {
      pageState.ws.send(JSON.stringify({
        id: id,
        method: method,
        params: params || {}
      }));
    } catch (sendErr) {
      clearTimeout(timer);
      delete pageState.pendingCmds[id];
      reject(sendErr);
    }
  }

  return new Promise(cmdPromise);
}

async function attachTarget(targetInfo) {
  if (!targetInfo || !targetInfo.webSocketDebuggerUrl) {
    throw new Error('Missing webSocketDebuggerUrl for CDP target.');
  }

  var pageId = targetInfo.id || ('page_' + Date.now());
  if (_pages[pageId] && _pages[pageId].ws && _pages[pageId].ws.readyState === WebSocket.OPEN) {
    return _pages[pageId];
  }

  var ws = new WebSocket(targetInfo.webSocketDebuggerUrl);
  var pageState = {
    id: pageId,
    targetId: targetInfo.id || pageId,
    ws: ws,
    url: targetInfo.url || 'about:blank',
    title: targetInfo.title || '',
    consoleLogs: [],
    pendingDialog: null,
    pendingCmds: {},
    nextCmdId: 0
  };

  function connectPromise(resolve, reject) {
    var settled = false;
    var connTimer = setTimeout(function onConnTimeout() {
      if (!settled) {
        settled = true;
        reject(new Error('Timed out connecting to CDP target WebSocket.'));
      }
    }, 8000);

    ws.onopen = function onWsOpen() {
      if (!settled) {
        settled = true;
        clearTimeout(connTimer);
        resolve();
      }
    };
    ws.onerror = function onWsError() {
      if (!settled) {
        settled = true;
        clearTimeout(connTimer);
        reject(new Error('Failed connecting to CDP target WebSocket.'));
      }
    };
  }

  ws.onmessage = function onWsMessage(evt) {
    try {
      var msg = JSON.parse(evt.data);
      if (msg.id !== undefined && pageState.pendingCmds[msg.id]) {
        var entry = pageState.pendingCmds[msg.id];
        delete pageState.pendingCmds[msg.id];
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || 'CDP error'));
        } else {
          entry.resolve(msg.result || {});
        }
        return;
      }

      if (msg.method === 'Runtime.consoleAPICalled' && msg.params) {
        var logArgs = Array.isArray(msg.params.args) ? msg.params.args : [];
        var parts = [];
        for (var ai = 0; ai < logArgs.length; ai++) {
          var arg = logArgs[ai];
          parts.push(arg.value !== undefined ? String(arg.value) : (arg.description || ''));
        }
        var level = msg.params.type || 'log';
        pageState.consoleLogs.push('[' + level + '] ' + parts.join(' '));
        if (pageState.consoleLogs.length > 100) {
          pageState.consoleLogs.shift();
        }
      } else if (msg.method === 'Runtime.exceptionThrown' && msg.params && msg.params.exceptionDetails) {
        var det = msg.params.exceptionDetails;
        var excText = (det.exception && det.exception.description) || det.text || 'Uncaught exception';
        pageState.consoleLogs.push('[error] ' + excText);
        if (pageState.consoleLogs.length > 100) {
          pageState.consoleLogs.shift();
        }
      } else if (msg.method === 'Page.frameNavigated' && msg.params && msg.params.frame && !msg.params.frame.parentId) {
        if (msg.params.frame.url) {
          pageState.url = msg.params.frame.url;
        }
      } else if (msg.method === 'Page.javascriptDialogOpening' && msg.params) {
        pageState.pendingDialog = {
          type: msg.params.type || 'alert',
          message: msg.params.message || '',
          defaultPrompt: msg.params.defaultPrompt || ''
        };
      } else if (msg.method === 'Page.javascriptDialogClosed') {
        pageState.pendingDialog = null;
      }
    } catch (parseErr) {
      console.debug('[CDP BROWSER] Non-fatal message parse error:', parseErr ? parseErr.message : parseErr);
    }
  };

  ws.onclose = function onWsClose() {
    for (var cmdId in pageState.pendingCmds) {
      var p = pageState.pendingCmds[cmdId];
      clearTimeout(p.timer);
      p.reject(new Error('CDP page closed.'));
    }
    pageState.pendingCmds = {};
    if (_pages[pageId] === pageState) {
      delete _pages[pageId];
    }
    if (_activePageId === pageId) {
      var keys = Object.keys(_pages);
      _activePageId = keys.length > 0 ? keys[0] : null;
    }
  };

  await new Promise(connectPromise);
  _pages[pageId] = pageState;
  _activePageId = pageId;

  await sendCdpCommand(pageState, 'Page.enable');
  await sendCdpCommand(pageState, 'Runtime.enable');
  await sendCdpCommand(pageState, 'DOM.enable');

  return pageState;
}

async function listPageTargets(port) {
  var res = await fetch('http://127.0.0.1:' + port + '/json/list');
  if (!res.ok) return [];
  var list = await res.json();
  var out = [];
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].type === 'page') {
        out.push(list[i]);
      }
    }
  }
  return out;
}

async function createTarget(port, url) {
  var targetUrl = url || 'about:blank';
  var endpoint = 'http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(targetUrl);
  var res = await fetch(endpoint, { method: 'PUT' });
  if (!res.ok) {
    res = await fetch(endpoint, { method: 'GET' });
  }
  if (!res.ok) {
    throw new Error('Failed to create browser tab (HTTP ' + res.status + ').');
  }
  return await res.json();
}

async function waitForPageReady(pageState, timeoutMs) {
  var maxMs = timeoutMs || 6000;
  var start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
        expression: 'JSON.stringify({ readyState: document.readyState, title: document.title || "", url: window.location.href || "" })',
        returnByValue: true
      }, 3000);
      var val = evalRes && evalRes.result && evalRes.result.value ? safeJsonParse(evalRes.result.value, null) : null;
      if (val) {
        pageState.title = val.title || pageState.title;
        pageState.url = val.url || pageState.url;
        if (val.readyState === 'complete' || val.readyState === 'interactive') {
          return val;
        }
      }
    } catch (waitErr) {
      console.debug('[CDP BROWSER] Waiting for load:', waitErr ? waitErr.message : waitErr);
    }
    await sleep(150);
  }
  return { title: pageState.title, url: pageState.url };
}

function getPageStateOrThrow(pageId) {
  var targetId = pageId || _activePageId;
  if (!targetId || !_pages[targetId]) {
    throw new Error('No active browser page. Call openBrowserPage first.');
  }
  return _pages[targetId];
}

export function buildElementResolutionExpression(selector, ref) {
  var selJson = JSON.stringify(selector || '');
  var refJson = JSON.stringify(ref || '');
  return '(function(){' +
    'var sel=' + selJson + ',ref=' + refJson + ';' +
    'function findEl(){' +
      'if(ref){var cleanRef=String(ref).replace(/^aria-ref=/,"");var r=document.querySelector("[data-coderun-ref=\\""+cleanRef+"\\"]");if(r)return r;}' +
      'if(sel){' +
        'if(sel.indexOf("aria-ref=")===0||sel.indexOf("elem_")===0){var c=sel.replace(/^aria-ref=/,"");var r2=document.querySelector("[data-coderun-ref=\\""+c+"\\"]");if(r2)return r2;}' +
        'try{var q=document.querySelector(sel);if(q)return q;}catch(_e){}' +
        'var lower=sel.toLowerCase();' +
        'var cands=document.querySelectorAll("a,button,input,select,textarea,[role=button],[role=link]");' +
        'for(var i=0;i<cands.length;i++){var t=(cands[i].innerText||cands[i].value||cands[i].getAttribute("aria-label")||cands[i].getAttribute("placeholder")||"").trim().toLowerCase();if(t&&t.indexOf(lower)!==-1)return cands[i];}' +
      '}' +
      'return null;' +
    '}' +
    'var el=findEl();' +
    'if(!el)return JSON.stringify({found:false});' +
    'el.scrollIntoView({block:"center",inline:"center"});' +
    'var rect=el.getBoundingClientRect();' +
    'if(!rect||rect.width<=0||rect.height<=0)return JSON.stringify({found:false,invisible:true});' +
    'return JSON.stringify({found:true,tag:el.tagName.toLowerCase(),x:rect.left+rect.width/2,y:rect.top+rect.height/2,width:rect.width,height:rect.height});' +
  '})()';
}

export async function openPage(url, forceNew, options) {
  options = options || {};
  var requestedUrl = url ? String(url).trim() : '';
  if (requestedUrl && !isAllowedBrowserUrl(requestedUrl)) {
    throw new Error('Unsupported browser URL scheme. Only http://, https://, file://, or about:blank are supported.');
  }

  var port = await ensureBrowserRunning(options.headless !== false);
  var shouldForceNew = Boolean(forceNew);
  var pageState = null;

  if (!shouldForceNew && _activePageId && _pages[_activePageId]) {
    pageState = _pages[_activePageId];
  } else {
    var existingTargets = await listPageTargets(port);
    if (!shouldForceNew && existingTargets.length > 0) {
      pageState = await attachTarget(existingTargets[0]);
    } else {
      var created = await createTarget(port, requestedUrl || 'about:blank');
      pageState = await attachTarget(created);
    }
  }

  if (requestedUrl && requestedUrl !== pageState.url) {
    pageState.consoleLogs = [];
    await sendCdpCommand(pageState, 'Page.navigate', { url: requestedUrl }, 15000);
    await waitForPageReady(pageState, 6000);
  } else {
    await waitForPageReady(pageState, 3000);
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
  var pageState = getPageStateOrThrow(options.pageId);
  var navType = options.type || 'url';

  if (navType === 'back') {
    await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'window.history.back()', returnByValue: true });
    await waitForPageReady(pageState, 4000);
  } else if (navType === 'forward') {
    await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'window.history.forward()', returnByValue: true });
    await waitForPageReady(pageState, 4000);
  } else if (navType === 'reload') {
    await sendCdpCommand(pageState, 'Page.reload', { ignoreCache: false });
    await waitForPageReady(pageState, 5000);
  } else {
    if (!isAllowedBrowserUrl(url)) {
      throw new Error('Unsupported navigation URL: ' + url);
    }
    pageState.consoleLogs = [];
    await sendCdpCommand(pageState, 'Page.navigate', { url: url }, 15000);
    await waitForPageReady(pageState, 6000);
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

  var targetId = pageId || _activePageId;
  if (!targetId || !_pages[targetId]) {
    return {
      title: 'Integrated Browser',
      url: 'about:blank',
      pageId: null,
      elements: [],
      bodyText: 'No browser page is open yet. Call openBrowserPage first.',
      consoleLogs: []
    };
  }

  var pageState = _pages[targetId];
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
      'elems.push({' +
        'refId:refId,' +
        'tag:el.tagName.toLowerCase(),' +
        'type:el.getAttribute("type")||"",' +
        'id:el.id||null,' +
        'text:(el.innerText||el.value||el.getAttribute("aria-label")||el.getAttribute("placeholder")||"").trim().slice(0,120)' +
      '});' +
    '}' +
    'var text=(document.body&&document.body.innerText?document.body.innerText:"").trim().slice(0,4000);' +
    'return JSON.stringify({title:document.title||"",url:window.location.href||"",bodyText:text,elements:elems});' +
  '})()';

  var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: script,
    returnByValue: true
  }, 8000);

  var parsed = evalRes && evalRes.result && evalRes.result.value ? safeJsonParse(evalRes.result.value, {}) : {};
  pageState.title = parsed.title || pageState.title;
  pageState.url = parsed.url || pageState.url;

  return {
    title: pageState.title || pageState.url || 'Integrated Browser',
    url: pageState.url || 'about:blank',
    pageId: pageState.id,
    elements: Array.isArray(parsed.elements) ? parsed.elements : [],
    bodyText: parsed.bodyText || '',
    consoleLogs: includeConsole !== false ? pageState.consoleLogs.slice(-20) : []
  };
}

export async function captureScreenshot(fullPage, pageId, sessionId) {
  var pageState = getPageStateOrThrow(pageId);
  var shotParams = { format: 'png' };

  if (fullPage) {
    try {
      var metrics = await sendCdpCommand(pageState, 'Page.getLayoutMetrics', {});
      var cs = metrics && (metrics.contentSize || metrics.cssContentSize);
      if (cs && cs.width > 0 && cs.height > 0) {
        shotParams.clip = {
          x: 0,
          y: 0,
          width: Math.ceil(cs.width),
          height: Math.ceil(cs.height),
          scale: 1
        };
        shotParams.captureBeyondViewport = true;
      }
    } catch (metricErr) {
      console.debug('[CDP BROWSER] Layout metrics fallback:', metricErr ? metricErr.message : metricErr);
    }
  }

  var shotRes = await sendCdpCommand(pageState, 'Page.captureScreenshot', shotParams, 15000);
  if (!shotRes || !shotRes.data) {
    throw new Error('CDP Page.captureScreenshot returned empty image data.');
  }

  var saved = await mediaManager.saveMediaFromDataOrUrl(null, sessionId || 'browser', 'data:image/png;base64,' + shotRes.data, 'png');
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

export async function click(selector, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  var pageState = getPageStateOrThrow(options.pageId);
  var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);

  var box = evalRes && evalRes.result && evalRes.result.value ? safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Element not found: ' + (selector || options.ref));
  }

  var btn = options.button || 'left';
  var clickCount = options.dblClick ? 2 : 1;
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  for (var ci = 1; ci <= clickCount; ci++) {
    await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: box.x,
      y: box.y,
      button: btn,
      clickCount: ci
    });
    await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: box.x,
      y: box.y,
      button: btn,
      clickCount: ci
    });
  }
  await sleep(120);
  return { message: 'Clicked ' + (selector || options.ref) };
}

export async function typeText(selector, text, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  if (typeof options === 'boolean') {
    options = { clearFirst: options };
  }
  var pageState = getPageStateOrThrow(options.pageId);
  var shouldClear = options.clearFirst !== false;
  var valueText = text !== undefined && text !== null ? String(text) : '';

  var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);
  var box = evalRes && evalRes.result && evalRes.result.value ? safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Input element not found: ' + (selector || options.ref));
  }

  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });

  if (shouldClear) {
    var clearExpr = '(function(){' +
      'var el=document.activeElement;' +
      'if(el&&"value"in el){el.value="";el.dispatchEvent(new Event("input",{bubbles:true}));}' +
    '})()';
    await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: clearExpr, returnByValue: true });
  }

  if (valueText) {
    await sendCdpCommand(pageState, 'Input.insertText', { text: valueText });
  }

  if (options.submit) {
    await sendCdpCommand(pageState, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sendCdpCommand(pageState, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  return { message: 'Typed into ' + (selector || options.ref) };
}

export async function hover(selector, options) {
  if (!selector && !(options && options.ref)) {
    throw new Error('selector or ref is required');
  }
  options = options || {};
  var pageState = getPageStateOrThrow(options.pageId);
  var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(selector, options.ref),
    returnByValue: true
  }, 6000);
  var box = evalRes && evalRes.result && evalRes.result.value ? safeJsonParse(evalRes.result.value, { found: false }) : { found: false };
  if (!box.found) {
    throw new Error('Element not found for hover: ' + (selector || options.ref));
  }
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  return { message: 'Hovered over ' + (selector || options.ref) };
}

export async function drag(sourceSelector, targetSelector, pageId) {
  if (!sourceSelector || !targetSelector) {
    throw new Error('sourceSelector and targetSelector are required');
  }
  var pageState = getPageStateOrThrow(pageId);
  var srcEval = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(sourceSelector, ''),
    returnByValue: true
  }, 6000);
  var dstEval = await sendCdpCommand(pageState, 'Runtime.evaluate', {
    expression: buildElementResolutionExpression(targetSelector, ''),
    returnByValue: true
  }, 6000);

  var srcBox = srcEval && srcEval.result && srcEval.result.value ? safeJsonParse(srcEval.result.value, { found: false }) : { found: false };
  var dstBox = dstEval && dstEval.result && dstEval.result.value ? safeJsonParse(dstEval.result.value, { found: false }) : { found: false };
  if (!srcBox.found || !dstBox.found) {
    throw new Error('Drag source or target element not found.');
  }

  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: srcBox.x, y: srcBox.y });
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: srcBox.x, y: srcBox.y, button: 'left', clickCount: 1 });
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: dstBox.x, y: dstBox.y });
  await sendCdpCommand(pageState, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: dstBox.x, y: dstBox.y, button: 'left', clickCount: 1 });
  return { message: 'Dragged ' + sourceSelector + ' to ' + targetSelector };
}

export async function handleDialogAction(action, promptText, pageId) {
  var pageState = getPageStateOrThrow(pageId);
  var accept = String(action || 'accept').toLowerCase() !== 'dismiss';
  await sendCdpCommand(pageState, 'Page.handleJavaScriptDialog', {
    accept: accept,
    promptText: promptText || ''
  }, 5000);
  pageState.pendingDialog = null;
  return { status: 200, action: accept ? 'accept' : 'dismiss', message: 'Dialog ' + (accept ? 'accepted' : 'dismissed') };
}

export async function evaluateCode(code, pageId, sessionId) {
  if (!code || typeof code !== 'string') throw new Error('code is required');
  var pageState = getPageStateOrThrow(pageId);

  async function dispatchPageRpc(op) {
    var m = op && op.method;
    var a = (op && Array.isArray(op.args)) ? op.args : [];
    if (m === 'goto') return await navigate(a[0], { pageId: pageState.id });
    if (m === 'click') return await click(a[0], Object.assign({ pageId: pageState.id }, (a[1] && typeof a[1] === 'object') ? a[1] : {}));
    if (m === 'fill') return await typeText(a[0], a[1], { pageId: pageState.id, clearFirst: true });
    if (m === 'type') return await typeText(a[0], a[1], Object.assign({ pageId: pageState.id, clearFirst: false }, (a[2] && typeof a[2] === 'object') ? a[2] : {}));
    if (m === 'hover') return await hover(a[0], { pageId: pageState.id });
    if (m === 'title') {
      var rt = await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'document.title || ""', returnByValue: true });
      return rt && rt.result ? rt.result.value : '';
    }
    if (m === 'url') {
      return pageState.url || '';
    }
    if (m === 'content') {
      var rc = await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: 'document.documentElement.outerHTML', returnByValue: true });
      return rc && rc.result ? rc.result.value : '';
    }
    if (m === 'evaluate') {
      var fnOrStr = a[0];
      var expr = typeof fnOrStr === 'string' ? fnOrStr : String(fnOrStr || '');
      if (a[1] !== undefined && a[0]) {
        expr = '(' + expr + ')(' + JSON.stringify(a[1]) + ')';
      }
      var re = await sendCdpCommand(pageState, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return re && re.result ? re.result.value : undefined;
    }
    if (m === 'waitForSelector') {
      var sel = a[0];
      var opts = (a[1] && typeof a[1] === 'object') ? a[1] : {};
      var parsedTimeout = opts.timeout !== undefined ? Number(opts.timeout) : NaN;
      var maxWait = Number.isFinite(parsedTimeout) ? Math.min(Math.max(parsedTimeout, 100), 30000) : 5000;
      var t0 = Date.now();
      while (Date.now() - t0 < maxWait) {
        var chk = await sendCdpCommand(pageState, 'Runtime.evaluate', {
          expression: buildElementResolutionExpression(sel, ''),
          returnByValue: true
        });
        var box = { found: false };
        try {
          if (chk && chk.result && chk.result.value) box = JSON.parse(chk.result.value);
        } catch (parseErr) {
          console.debug('[CDP] Element check parse fallback:', parseErr ? parseErr.message : parseErr);
        }
        if (box.found) return true;
        await sleep(150);
      }
      throw new Error('Timeout waiting for selector: ' + sel);
    }
    if (m === 'screenshot') {
      return await captureScreenshot(Boolean(a[0] && a[0].fullPage), pageState.id, sessionId);
    }
    throw new Error('Unsupported page method: ' + m);
  }

  function hostDispatch(opJson, vmResolve, vmReject) {
    try {
      var op = JSON.parse(String(opJson || '{}'));
      dispatchPageRpc(op).then(function onRpcDone(resVal) {
        var serialized = resVal === undefined ? 'null' : JSON.stringify(resVal);
        vmResolve(serialized === undefined ? 'null' : serialized);
      }, function onRpcErr(err) {
        vmReject(String(err ? (err.message || err) : 'Playwright call failed'));
      });
    } catch (parseErr) {
      vmReject(String(parseErr ? parseErr.message : parseErr));
    }
  }

  var sandbox = vm.createContext({
    __hostDispatch: hostDispatch,
    __scriptSource: code
  }, {
    codeGeneration: { strings: false, wasm: false }
  });

  var vmBootstrap =
    'var __dispatch = globalThis.__hostDispatch;\n' +
    'var __code = globalThis.__scriptSource;\n' +
    'delete globalThis.__hostDispatch;\n' +
    'delete globalThis.__scriptSource;\n' +
    'function __call(method, args) {\n' +
    '  return new Promise(function __vmPromise(resolve, reject) {\n' +
    '    __dispatch(JSON.stringify({ method: method, args: args }), function __onOk(jsonStr) {\n' +
    '      try { resolve(JSON.parse(jsonStr)); } catch (e) { resolve(undefined); }\n' +
    '    }, function __onFail(msg) {\n' +
    '      reject(new Error(String(msg || "Playwright operation failed")));\n' +
    '    });\n' +
    '  });\n' +
    '}\n' +
    'var page = {\n' +
    '  goto: function gotoPage(u) { return __call("goto", [u]); },\n' +
    '  click: function clickSel(sel, opts) { return __call("click", [sel, opts || {}]); },\n' +
    '  fill: function fillSel(sel, val) { return __call("fill", [sel, val]); },\n' +
    '  type: function typeSel(sel, val, opts) { return __call("type", [sel, val, opts || {}]); },\n' +
    '  hover: function hoverSel(sel) { return __call("hover", [sel]); },\n' +
    '  title: function getTitle() { return __call("title", []); },\n' +
    '  url: function getUrl() { return __call("url", []); },\n' +
    '  content: function getContent() { return __call("content", []); },\n' +
    '  evaluate: function evalInPage(fnOrStr, arg) { return __call("evaluate", [typeof fnOrStr === "function" ? fnOrStr.toString() : String(fnOrStr || ""), arg]); },\n' +
    '  waitForSelector: function waitForSel(sel, opts) { return __call("waitForSelector", [sel, opts || {}]); },\n' +
    '  screenshot: function takeShot(opts) { return __call("screenshot", [opts || {}]); }\n' +
    '};\n' +
    'Promise.resolve().then(function __execUserCode() {\n' +
    '  return (async function __userSnippet(page) {\n' + code + '\n  })(page);\n' +
    '});';

  var outPromise = vm.runInContext(vmBootstrap, sandbox, { timeout: 15000 });
  var out = await Promise.race([
    outPromise,
    new Promise(function onVmTimeout(_, reject) {
      setTimeout(function onVmTimeElapsed() {
        reject(new Error('runPlaywrightCode execution timed out after 30s'));
      }, 30000);
    })
  ]);
  return { evalResult: out !== undefined ? out : 'Executed Playwright snippet successfully.' };
}

export async function disposeBrowser() {
  var pageIds = Object.keys(_pages);
  for (var i = 0; i < pageIds.length; i++) {
    var ps = _pages[pageIds[i]];
    if (ps && ps.ws) {
      try {
        ps.ws.close();
      } catch (wsErr) {
        console.debug('[CDP BROWSER] Error closing WebSocket:', wsErr ? wsErr.message : wsErr);
      }
    }
  }
  _pages = {};
  _activePageId = null;

  var hadProc = Boolean(_browserProc);
  if (_browserProc) {
    var procToKill = _browserProc;
    _browserProc = null;
    try {
      procToKill.kill();
    } catch (killErr) {
      console.debug('[CDP BROWSER] Error killing browser process:', killErr ? killErr.message : killErr);
    }
  }
  _browserPort = 0;

  if (_tempUserDir) {
    var dirToClean = _tempUserDir;
    _tempUserDir = null;
    if (!hadProc) {
      try {
        fs.rmSync(dirToClean, { recursive: true, force: true });
      } catch (rmErr) {
        console.debug('[CDP BROWSER] Deferred temp dir cleanup notice:', rmErr ? rmErr.message : rmErr);
      }
    }
  }
}
