// cdpProtocol.js
// Implements Chrome DevTools Protocol WebSocket RPC transport and target attachment.
// Pure functions, traditional function declarations only.

import * as cs from './cdpState.js';

// ==========================================
// CDP WEBSOCKET TRANSPORT & TARGET ATTACHMENT
// ==========================================

// Existing sockets can be used even when the host has no global constructor.
const WEBSOCKET_OPEN = 1;

export function sendCdpCommand(pageState, method, params, timeoutMs) {
  if (pageState?.ws?.readyState !== WEBSOCKET_OPEN) {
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

export async function attachTarget(targetInfo) {
  if (!targetInfo || !targetInfo.webSocketDebuggerUrl) {
    throw new Error('Missing webSocketDebuggerUrl for CDP target.');
  }

  var state = cs.getCdpState();
  var pageId = targetInfo.id || ('page_' + Date.now());
  if (state.pages[pageId]?.ws?.readyState === WEBSOCKET_OPEN) {
    return state.pages[pageId];
  }

  if (typeof WebSocket !== 'function') {
    throw new Error('Opening a new CDP target requires a runtime with WebSocket support.');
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

      if (msg.method === 'Network.responseReceived' && msg.params?.response?.status >= 400) {
        var response = msg.params.response;
        pageState.failedRequests.push({ loader: msg.params.loaderId, status: response.status, type: msg.params.type });
        if (pageState.failedRequests.length > 30) pageState.failedRequests.shift();
      } else if (msg.method === 'Network.loadingFailed' && !msg.params?.canceled) {
        pageState.failedRequests.push({ status: 'failed', type: msg.params?.type });
        if (pageState.failedRequests.length > 30) pageState.failedRequests.shift();
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params) {
        var logArgs = Array.isArray(msg.params.args) ? msg.params.args : [];
        var parts = [];
        for (var ai = 0; ai < logArgs.length; ai++) {
          var arg = logArgs[ai];
          parts.push(arg.value !== undefined ? String(arg.value) : (arg.description || ''));
        }
        var level = msg.params.type || 'log';
        if (level === 'error' || level === 'assert') pageState.errorCount++;
        pageState.consoleLogs.push('[' + level + '] ' + parts.join(' '));
        if (pageState.consoleLogs.length > 100) {
          pageState.consoleLogs.shift();
        }
      } else if (msg.method === 'Runtime.exceptionThrown' && msg.params && msg.params.exceptionDetails) {
        var det = msg.params.exceptionDetails;
        pageState.errorCount++;
        var excText = (det.exception && det.exception.description) || det.text || 'Uncaught exception';
        pageState.consoleLogs.push('[error] ' + excText);
        if (pageState.consoleLogs.length > 100) {
          pageState.consoleLogs.shift();
        }
      } else if (msg.method === 'Page.frameNavigated' && msg.params && msg.params.frame && !msg.params.frame.parentId) {
        pageState.navigation = (pageState.navigation || 0) + 1;
        pageState.errorCount = 0;
        pageState.consoleLogs = [];
        var currentFailures = [];
        for (var failure of pageState.failedRequests) {
          if (failure.loader && failure.loader === msg.params.frame.loaderId) currentFailures.push(failure);
        }
        pageState.failedRequests = currentFailures;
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
    if (state.pages[pageId] === pageState) {
      delete state.pages[pageId];
    }
    if (state.activePageId === pageId) {
      var keys = Object.keys(state.pages);
      state.activePageId = keys.length > 0 ? keys[0] : null;
    }
  };

  await new Promise(connectPromise);
  state.pages[pageId] = pageState;
  state.activePageId = pageId;

  pageState.failedRequests = [];
  pageState.errorCount = 0;
  await sendCdpCommand(pageState, 'Page.enable');
  try {
    await sendCdpCommand(pageState, 'Network.enable');
    pageState.networkEnabled = true;
  } catch (error) {
    console.debug('[CDP] Network monitoring unavailable', error.message);
  }
  await sendCdpCommand(pageState, 'Runtime.enable');
  await sendCdpCommand(pageState, 'DOM.enable');

  return pageState;
}

export async function listPageTargets(port) {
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

export async function createTarget(port, url) {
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

export async function waitForPageReady(pageState, timeoutMs) {
  var maxMs = timeoutMs || 6000;
  var start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      var evalRes = await sendCdpCommand(pageState, 'Runtime.evaluate', {
        expression: 'JSON.stringify({ readyState: document.readyState, title: document.title || "", url: window.location.href || "" })',
        returnByValue: true
      }, 3000);
      var val = evalRes && evalRes.result && evalRes.result.value ? cs.safeJsonParse(evalRes.result.value, null) : null;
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
    await cs.sleep(150);
  }
  return { title: pageState.title, url: pageState.url };
}
