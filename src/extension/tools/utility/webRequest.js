// ==========================================
// WEB REQUEST TOOL (SSRF-GUARDED)
// ==========================================

import * as us from '../urlSecurity.js';
import * as wm from '../../manager/agent/workModes.js';

// Perform an SSRF-validated HTTP request with manual redirect revalidation
export async function* webRequestTool(args, context) {
  var url = (args && args.url) || '';
  var method = ((args && args.method) || 'GET').toUpperCase();
  var headers = us.cloneHeaders(args && args.headers);
  var body = (args && args.body) || null;

  yield { type: 'action', action: 'web_request', message: 'HTTP Request: ' + method + ' ' + url };

  var ssrfCheck = await us.validateExternalUrl(url, { allowLocalhost: false });
  if (ssrfCheck.blocked) {
    yield { type: 'tool_result', tool: 'web_request', success: false, message: 'SSRF Protection: Access blocked (' + ssrfCheck.reason + ').' };
    return;
  }

  var abortCtrl = new AbortController();
  var timeoutTimer = setTimeout(function onNetTimeout() {
    abortCtrl.abort();
  }, 15000);

  var sessionController = (context && context.signal) || null;
  var sessionSignal = sessionController && sessionController.signal ? sessionController.signal : sessionController;
  function handleSessionAbort() {
    abortCtrl.abort();
  }
  if (sessionSignal) {
    if (sessionSignal.aborted || (sessionController && sessionController.stopped)) {
      abortCtrl.abort();
    } else if (sessionSignal.addEventListener) {
      sessionSignal.addEventListener('abort', handleSessionAbort);
    }
  }

  try {
    var options = {
      method: method,
      headers: headers,
      redirect: 'manual',
      signal: abortCtrl.signal
    };
    if (body && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
      options.body = typeof body === 'object' ? JSON.stringify(body) : String(body);
      if (!options.headers['Content-Type'] && !options.headers['content-type']) {
        options.headers['Content-Type'] = 'application/json';
      }
    }

    var currentUrl = url;
    var res = null;
    var hops = 0;
    var maxHops = 5;

    while (hops <= maxHops) {
      res = await fetch(currentUrl, options);
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (res.body && typeof res.body.cancel === 'function') {
          try {
            await res.body.cancel();
          } catch (cancelErr) {
            console.debug('[TOOLS:WEB] Redirect cancel skipped:', cancelErr ? cancelErr.message : cancelErr);
          }
        }
        hops++;
        var location = res.headers.get('location');
        var redirectUrl = new URL(location, currentUrl).toString();

        if (!wm.permitted(context?.sessionId, 'web_request', null, { url: redirectUrl })) {
          yield { type: 'tool_result', tool: 'web_request', success: false, message: 'Plan only follows public HTTPS redirects without credentials.' };
          return;
        }
        var redirectCheck = await us.validateExternalUrl(redirectUrl, { allowLocalhost: false });
        if (redirectCheck.blocked) {
          yield { type: 'tool_result', tool: 'web_request', success: false, message: 'SSRF Protection: Redirect destination blocked (' + redirectCheck.reason + ').' };
          return;
        }

        options.headers = us.sanitizeRedirectHeaders(options.headers, currentUrl, redirectUrl);
        currentUrl = redirectUrl;
        if (res.status === 307 || res.status === 308) {
          // Preserve method and body for 307/308
        } else if (res.status === 303 || ((res.status === 301 || res.status === 302) && options.method === 'POST')) {
          options.method = 'GET';
          delete options.body;
        }
        continue;
      }
      break;
    }

    if (hops > maxHops) {
      yield { type: 'tool_result', tool: 'web_request', success: false, message: 'Too many redirects (exceeded limit of ' + maxHops + ').' };
      return;
    }

    var bodyBuf = await us.readFetchBodyWithLimit(res, 1024 * 1024);
    var resText = bodyBuf.toString('utf8');
    var maxBodyLen = 8000;
    var truncated = false;
    if (resText.length > maxBodyLen) {
      resText = resText.substring(0, maxBodyLen);
      truncated = true;
    }

    var resHeaders = {};
    var headerEntries = res.headers.entries();
    for (var entry of headerEntries) {
      resHeaders[entry[0]] = entry[1];
    }

    yield {
      type: 'tool_result',
      tool: 'web_request',
      success: true,
      url: currentUrl,
      status: res.status,
      status_text: res.statusText,
      headers: resHeaders,
      content: resText + (truncated ? '\n\n[Response body truncated for brevity]' : '')
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'web_request', success: false, message: 'HTTP Request failed: ' + err.message };
  } finally {
    clearTimeout(timeoutTimer);
    if (sessionSignal && sessionSignal.removeEventListener) {
      sessionSignal.removeEventListener('abort', handleSessionAbort);
    }
  }
}
