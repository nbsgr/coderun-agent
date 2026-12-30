import * as http from 'node:http';
import * as net from 'node:net';
import * as timers from 'node:timers/promises';

function normalizeUrl(input) {
  var url = new URL(input);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      !url.port || url.password || url.username || url.search || url.hash) {
    throw new Error('Use a local HTTP URL with an explicit port and no credentials, query or fragment.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url;
}

function stopped(context) {
  return context?.signal?.aborted || context?.signal?.stopped || context?.signal?.signal?.aborted;
}

function portInUse(url) {
  function connect(resolve) {
    var socket = net.connect(Number(url.port), url.hostname === '[::1]' ? '::1' : url.hostname);
    function finish(busy) {
      socket.destroy();
      resolve(busy);
    }
    function occupied() {
      finish(true);
    }
    function failed(error) {
      finish(error.code !== 'ECONNREFUSED');
    }
    socket.once('connect', occupied);
    socket.once('error', failed);
    socket.setTimeout(750, occupied);
  }
  return new Promise(connect);
}

export async function checkPort(input, context) {
  var url = normalizeUrl(input);
  if (await portInUse(url)) throw new Error('Port ' + url.port + ' is occupied or unavailable. Inspect the existing server or choose another port.');
  if (stopped(context)) throw new Error('Server startup cancelled.');
  return url;
}

function probe(url) {
  function request(resolve) {
    var req = http.get(url, { agent: false }, received);
    var timer = setTimeout(failed, 800);
    function received(response) {
      clearTimeout(timer);
      response.destroy();
      resolve(response.statusCode);
    }
    function failed() {
      clearTimeout(timer);
      req.destroy();
      resolve(0);
    }
    req.once('error', failed);
  }
  return new Promise(request);
}

export async function waitForServer(url, task, context) {
  var deadline = Date.now() + 10000;
  var status = 0;
  while (Date.now() < deadline) {
    if (stopped(context)) return { status: 'cancelled', message: 'Stopped waiting for server readiness.' };
    if (!task || !['running', 'submitted_to_terminal'].includes(task.status)) {
      return { status: 'exited', message: 'Server task exited before readiness. Inspect terminal output.' };
    }
    status = await probe(url);
    if (status >= 200 && status < 400 && !stopped(context) && ['running', 'submitted_to_terminal'].includes(task.status)) {
      return { status: 'ready', url: url.href, httpStatus: status, message: 'HTTP ' + status + ' at ' + url.href + '. Inspect the rendered page with readPage.' };
    }
    await timers.setTimeout(200);
  }
  return { status: 'timeout', httpStatus: status, message: 'Readiness timed out. Inspect the existing task before starting another process.' };
}
