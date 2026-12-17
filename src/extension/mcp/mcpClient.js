// mcpClient.js — Production-grade Model Context Protocol (MCP) Client
// Communicates with MCP servers via JSON-RPC 2.0 over stdio or SSE/HTTP.

import * as child_process from 'child_process';
import * as readline from 'readline';
import * as http from 'http';
import * as https from 'https';
import { StringDecoder } from 'string_decoder';
import { URL } from 'url';
import * as path from 'path';
import * as os from 'os';
import { existsSync } from 'fs';
import { isPythonCommand, preparePythonSpawn, formatPythonMissingModuleTip, resolvePythonVenvExecutable } from './pythonMcpManager.js';
import * as re from './transport/readRpcEvents.js';
import * as ps from './transport/parseStreamableHttpResponse.js';
import * as ev from '../tools/shared/getExtensionVersion.js';

var DEFAULT_MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;

function noopRequestCallback() {}

function parseArgString(str) {
  var out = [];
  var re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  var m;
  while ((m = re.exec(String(str || ''))) !== null) {
    out.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
  }
  return out;
}

function parseJsonSafe(str) {
  try {
    return JSON.parse(str);
  } catch (parseErr) {
    console.debug('[MCP CLIENT] Ignored non-JSON stdout line:', parseErr ? parseErr.message : parseErr);
    return null;
  }
}

export function quoteWindowsShellToken(value) {
  var str = String(value === undefined || value === null ? '' : value);
  if (str.length === 0) return '""';
  if (!/[\s"&|<>()^%!]/.test(str)) return str;
  return '"' + str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"';
}

export function resolveStdioSpawnSpec(cmd, args, mergedEnv, spawnCwd, useShell, platformOverride) {
  var platformName = platformOverride || process.platform;
  var safeArgs = Array.isArray(args) ? args.slice() : [String(args)];
  var spawnOpts = {
    env: mergedEnv,
    shell: false,
    windowsHide: true
  };
  if (spawnCwd) {
    spawnOpts.cwd = spawnCwd;
  }

  if (useShell && platformName === 'win32') {
    var tokens = [quoteWindowsShellToken(cmd)];
    for (var i = 0; i < safeArgs.length; i++) {
      tokens.push(quoteWindowsShellToken(safeArgs[i]));
    }
    spawnOpts.windowsVerbatimArguments = true;
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', '"' + tokens.join(' ') + '"'],
      options: spawnOpts
    };
  }

  if (useShell) {
    spawnOpts.shell = true;
  }
  return {
    command: cmd,
    args: safeArgs,
    options: spawnOpts
  };
}

export function createMcpClient(serverConfig) {
  var config = serverConfig || {};
  var serverName = config.name || config.id || 'unnamed-server';
  var transport = config.transport || 'stdio';

  var proc = null;
  var readlineInterface = null;
  var nextRequestId = 1;
  var pendingRequests = {};
  var stderrBuffer = [];
  var isConnected = false;
  var serverCapabilities = null;
  var sseReq = null;
  var sseRes = null;
  var sseMessageEndpoint = null;
  var httpSessionId = null;
  var stoppedByClient = false;
  var disconnectHandler = typeof config.onDisconnect === 'function' ? config.onDisconnect : null;
  var notificationHandler = typeof config.onNotification === 'function' ? config.onNotification : null;

  function notifyDisconnect(reason) {
    if (stoppedByClient || typeof disconnectHandler !== 'function') return;
    try {
      disconnectHandler({ serverName: serverName, reason: reason });
    } catch (cbErr) {
      console.debug('[MCP CLIENT] Disconnect callback failed:', cbErr ? cbErr.message : cbErr);
    }
  }

  function recordStderr(data) {
    if (!data) return;
    var text = String(data).trim();
    if (!text) return;
    stderrBuffer.push(text);
    if (stderrBuffer.length > 30) {
      stderrBuffer.shift();
    }
  }

  function getRecentStderr() {
    return stderrBuffer.join('\n');
  }

  function handleServerLine(line) {
    var trimmed = String(line || '').trim();
    if (!trimmed) return;

    var msg = parseJsonSafe(trimmed);
    if (!msg || typeof msg !== 'object') return;

    if (msg.id === undefined && typeof msg.method === 'string') {
      if (typeof notificationHandler === 'function') {
        try {
          notificationHandler(msg);
        } catch (notifErr) {
          console.debug('[MCP CLIENT] Notification handler failed:', notifErr ? notifErr.message : notifErr);
        }
      }
      return;
    }

    if (msg.id !== undefined && pendingRequests[msg.id]) {
      var req = pendingRequests[msg.id];
      delete pendingRequests[msg.id];
      if (req.timer) {
        clearTimeout(req.timer);
      }

      if (msg.error) {
        var errMsg = msg.error.message || 'MCP error ' + (msg.error.code || '');
        req.reject(new Error(errMsg));
      } else {
        req.resolve(msg.result);
      }
    }
  }

  function handleProcessExit(code, signal) {
    isConnected = false;
    var exitReason = 'MCP server "' + serverName + '" exited with code ' + code + ' (signal: ' + signal + ')';
    var recentErrors = getRecentStderr();
    if (recentErrors) {
      exitReason += '\nProcess stderr:\n' + recentErrors;
      var pyTip = formatPythonMissingModuleTip(recentErrors);
      if (pyTip) {
        exitReason += pyTip;
      }
    }

    var keys = Object.keys(pendingRequests);
    for (var i = 0; i < keys.length; i++) {
      var req = pendingRequests[keys[i]];
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error(exitReason));
    }
    pendingRequests = {};
    notifyDisconnect(exitReason);
  }

  function handleProcessError(err) {
    isConnected = false;
    var errorMsg = 'MCP server process error [' + serverName + ']: ' + (err.message || String(err));
    var keys = Object.keys(pendingRequests);
    for (var i = 0; i < keys.length; i++) {
      var req = pendingRequests[keys[i]];
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error(errorMsg));
    }
    pendingRequests = {};
    notifyDisconnect(errorMsg);
  }

  function sendRpcRequest(method, params, timeoutMs) {
    timeoutMs = timeoutMs || 45000;

    function requestExecutor(resolve, reject) {
      if (transport === 'stdio') {
        if (!proc || !proc.stdin || !proc.stdin.writable) {
          reject(new Error('MCP server "' + serverName + '" is not running or stdin is closed'));
          return;
        }

        var id = nextRequestId++;
        var payload = JSON.stringify({
          jsonrpc: '2.0',
          id: id,
          method: method,
          params: params || {}
        }) + '\n';

        var timer = setTimeout(function onRpcTimeout() {
          if (pendingRequests[id]) {
            delete pendingRequests[id];
            var details = getRecentStderr();
            reject(new Error('MCP request "' + method + '" to "' + serverName + '" timed out after ' + timeoutMs + 'ms' + (details ? '\nStderr: ' + details : '')));
          }
        }, timeoutMs);

        pendingRequests[id] = { resolve: resolve, reject: reject, timer: timer };
        proc.stdin.write(payload);
      } else if (transport === 'sse' || transport === 'http') {
        sendHttpRequest(method, params, timeoutMs, resolve, reject);
      } else {
        reject(new Error('Unsupported MCP transport: ' + transport));
      }
    }

    return new Promise(requestExecutor);
  }

  function sendRpcNotification(method, params) {
    if (transport === 'stdio') {
      if (!proc || !proc.stdin || !proc.stdin.writable) return;
      var payload = JSON.stringify({
        jsonrpc: '2.0',
        method: method,
        params: params || {}
      }) + '\n';
      proc.stdin.write(payload);
    } else if (transport === 'sse' || transport === 'http') {
      sendHttpRequest(method, params, 10000, noopRequestCallback, noopRequestCallback, true);
    }
  }

  function sendHttpRequest(method, params, timeoutMs, resolve, reject, isNotification) {
    var targetUrl = (transport === 'http') ? config.url : (sseMessageEndpoint || config.url);
    if (!targetUrl) {
      reject(new Error('No URL specified for MCP HTTP/SSE transport'));
      return;
    }

    var rpcMsg = {
      jsonrpc: '2.0',
      method: method,
      params: params || {}
    };
    var id = null;
    if (!isNotification) {
      id = nextRequestId++;
      rpcMsg.id = id;
    }
    var postData = JSON.stringify(rpcMsg);

    var parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (parseErr) {
      reject(new Error('Invalid MCP URL: ' + targetUrl + ' (' + parseErr.message + ')'));
      return;
    }

    var isHttps = parsedUrl.protocol === 'https:';
    var clientLib = isHttps ? https : http;

    var reqHeaders = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(postData)
    };

    if (config.headers) {
      for (var h in config.headers) {
        reqHeaders[h] = config.headers[h];
      }
    }

    if (transport === 'http' && httpSessionId && !reqHeaders['Mcp-Session-Id'] && !reqHeaders['mcp-session-id']) {
      reqHeaders['Mcp-Session-Id'] = httpSessionId;
    }

    var reqOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'POST',
      headers: reqHeaders,
      timeout: timeoutMs
    };

    var sseWaitTimer = null;
    if (!isNotification && transport === 'sse') {
      sseWaitTimer = setTimeout(function onSsePostTimeout() {
        if (pendingRequests[id]) {
          delete pendingRequests[id];
          reject(new Error('MCP SSE request "' + method + '" to "' + serverName + '" timed out after ' + timeoutMs + 'ms'));
        }
      }, timeoutMs);
      pendingRequests[id] = { resolve: resolve, reject: reject, timer: sseWaitTimer };
    }

    var req = clientLib.request(reqOptions, function handleResponse(res) {
      var respSessionId = res.headers && (res.headers['mcp-session-id'] || res.headers['Mcp-Session-Id']);
      if (respSessionId && typeof respSessionId === 'string') {
        httpSessionId = respSessionId;
      }

      if (transport === 'http' && !isNotification && res.statusCode < 400 &&
          String(res.headers['content-type']).toLowerCase().includes('text/event-stream')) {
        re.readRpcEvents(res, id, resolve, reject);
        return;
      }
      var chunks = [];
      var bodyBytes = 0;
      var maxHttpBytes = Number(process.env.CODERUN_MCP_MAX_HTTP_BYTES) || DEFAULT_MAX_HTTP_BODY_BYTES;
      var bodyLimitExceeded = false;
      res.on('data', function handleChunk(chunk) {
        if (bodyLimitExceeded) return;
        var chunkLen = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk || ''), 'utf8');
        bodyBytes += chunkLen;
        if (bodyBytes > maxHttpBytes) {
          bodyLimitExceeded = true;
          chunks = [];
          if (!isNotification && transport === 'sse' && pendingRequests[id]) {
            clearTimeout(pendingRequests[id].timer);
            delete pendingRequests[id];
          }
          if (typeof res.destroy === 'function') res.destroy();
          reject(new Error('[MCP] HTTP response body exceeded ' + maxHttpBytes + ' byte limit'));
          return;
        }
        chunks.push(chunk);
      });

      res.on('error', function handleResError(resErr) {
        if (bodyLimitExceeded) return;
        if (!isNotification && transport === 'sse' && pendingRequests[id]) {
          clearTimeout(pendingRequests[id].timer);
          delete pendingRequests[id];
        }
        reject(resErr);
      });

      res.on('end', function handleEnd() {
        if (bodyLimitExceeded) return;
        var body = Buffer.concat(chunks).toString('utf8');
        var contentType = (res.headers && res.headers['content-type']) || '';
        var parsed = ps.extractJsonRpcFromHttpResponse(body, contentType, id);
        if (res.statusCode && res.statusCode >= 400) {
          if (!isNotification && transport === 'sse' && pendingRequests[id]) {
            clearTimeout(pendingRequests[id].timer);
            delete pendingRequests[id];
          }
          reject(new Error('MCP server returned HTTP ' + res.statusCode + ': ' + body));
          return;
        }

        if (isNotification) {
          resolve();
          return;
        }

        if (parsed && typeof parsed === 'object') {
          if (transport === 'sse' && pendingRequests[id]) {
            clearTimeout(pendingRequests[id].timer);
            delete pendingRequests[id];
          }
          if (parsed.error) {
            reject(new Error(parsed.error.message || 'MCP Error'));
          } else {
            resolve(parsed.result !== undefined ? parsed.result : parsed);
          }
        } else if (transport === 'sse' && (!body || !body.trim() || res.statusCode === 202)) {
          // Response will arrive asynchronously over the open SSE GET stream
          return;
        } else {
          if (transport === 'sse' && pendingRequests[id]) {
            clearTimeout(pendingRequests[id].timer);
            delete pendingRequests[id];
          }
          reject(new Error('Missing matching MCP response for request ' + id));
        }
      });
    });

    req.on('timeout', function handleTimeout() {
      if (!isNotification && transport === 'sse' && pendingRequests[id]) {
        clearTimeout(pendingRequests[id].timer);
        delete pendingRequests[id];
      }
      req.destroy();
      reject(new Error('MCP HTTP request to "' + serverName + '" timed out'));
    });

    req.on('error', function handleError(err) {
      if (!isNotification && transport === 'sse' && pendingRequests[id]) {
        clearTimeout(pendingRequests[id].timer);
        delete pendingRequests[id];
      }
      reject(err);
    });

    req.write(postData);
    req.end();
  }

  function startStdio() {
    async function stdioPromise(resolve, reject) {
      try {
        var cmd = config.command;
        if (!cmd) {
          reject(new Error('No command specified for stdio MCP server "' + serverName + '"'));
          return;
        }

        var rawArgs = config.args || [];
        var args = Array.isArray(rawArgs) ? rawArgs.slice() : parseArgString(rawArgs);

        var mergedEnv = Object.assign({}, process.env, config.env || {});

        var isWin = process.platform === 'win32';
        var useShell = false;
        if (isWin && (cmd === 'npx' || cmd === 'npm' || cmd === 'yarn' || cmd === 'pnpm' || cmd === 'uvx')) {
          useShell = true;
        }

        var spawnCwd = config.cwd || undefined;

        if (isPythonCommand(cmd)) {
          var pySpawn = await preparePythonSpawn(config, spawnCwd);
          cmd = pySpawn.command;
          args = pySpawn.args;
          mergedEnv = pySpawn.env;
          spawnCwd = pySpawn.cwd;
          useShell = Boolean(pySpawn.useShell);
        } else {
          var venvScript = resolvePythonVenvExecutable(cmd, spawnCwd);
          if (venvScript) {
            cmd = venvScript;
            mergedEnv.PYTHONUNBUFFERED = '1';
            mergedEnv.PYTHONIOENCODING = 'utf-8';
            if (isWin && venvScript.toLowerCase().endsWith('.cmd')) {
              useShell = true;
            }
          } else if (cmd && cmd.indexOf('/') === -1 && cmd.indexOf('\\') === -1) {
            var isoNpmBin = path.join(os.homedir(), '.coderun', 'npm-env', 'node_modules', '.bin');
            var npmCandidate = path.join(isoNpmBin, isWin ? (cmd + '.cmd') : cmd);
            if (existsSync(npmCandidate)) {
              cmd = npmCandidate;
              if (isWin) useShell = true;
            }
          }
        }

        var spawnSpec = resolveStdioSpawnSpec(cmd, args, mergedEnv, spawnCwd, useShell);
        proc = child_process.spawn(spawnSpec.command, spawnSpec.args, spawnSpec.options);

        proc.stderr.on('data', recordStderr);
        proc.on('error', handleProcessError);
        proc.on('close', handleProcessExit);

        readlineInterface = readline.createInterface({
          input: proc.stdout,
          terminal: false
        });

        readlineInterface.on('line', handleServerLine);

        // Perform MCP Protocol Handshake
        sendRpcRequest('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: {
            name: 'CodeRun-Agent',
            version: ev.getExtensionVersion()
          }
        }, 30000).then(function onInitSuccess(initResult) {
          isConnected = true;
          serverCapabilities = initResult ? initResult.capabilities : null;

          // Send initialized notification as required by MCP spec
          sendRpcNotification('notifications/initialized', {});
          resolve(initResult);
        }).catch(function onInitFail(err) {
          isConnected = false;
          var stderrOutput = getRecentStderr();
          var errText = (err && err.message) ? err.message : String(err);
          var fullErr = 'Failed to initialize MCP server "' + serverName + '": ' + errText;
          // Avoid duplicating stderr and CodeRun Tip when handleProcessExit already appended them
          if (stderrOutput && errText.indexOf('Process stderr:') === -1) {
            fullErr += '\nStderr output:\n' + stderrOutput;
            if (errText.indexOf('CodeRun Tip:') === -1) {
              var pyTipInit = formatPythonMissingModuleTip(stderrOutput);
              if (pyTipInit) {
                fullErr += pyTipInit;
              }
            }
          }
          stop();
          reject(new Error(fullErr));
        });
      } catch (err) {
        reject(err);
      }
    }

    return new Promise(stdioPromise);
  }

  function startSse() {
    function ssePromise(resolve, reject) {
      var sseUrl = config.url;
      if (!sseUrl) {
        reject(new Error('No URL specified for SSE MCP server "' + serverName + '"'));
        return;
      }

      var parsedUrl;
      try {
        parsedUrl = new URL(sseUrl);
      } catch (err) {
        reject(new Error('Invalid SSE URL for "' + serverName + '": ' + err.message));
        return;
      }

      var isHttps = parsedUrl.protocol === 'https:';
      var clientLib = isHttps ? https : http;

      var reqHeaders = {
        'Accept': 'text/event-stream',
        'Cache-Control': 'no-cache'
      };

      if (config.headers) {
        for (var h in config.headers) {
          reqHeaders[h] = config.headers[h];
        }
      }

      var reqOptions = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'GET',
        headers: reqHeaders
      };

      sseReq = clientLib.request(reqOptions, function handleSseResponse(res) {
        sseRes = res;
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          reject(new Error('SSE endpoint returned HTTP ' + res.statusCode));
          return;
        }

        isConnected = true;
        var sseDecoder = new StringDecoder('utf8');
        var sseBuffer = '';
        var currentEventType = '';
        var initStarted = false;

        var endpointWaitTimer = setTimeout(function onEndpointTimeout() {
          if (!initStarted) {
            beginSseInitialize();
          }
        }, 5000);

        function beginSseInitialize() {
          if (initStarted) return;
          initStarted = true;
          clearTimeout(endpointWaitTimer);
          sendRpcRequest('initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: {
              name: 'CodeRun-Agent',
              version: ev.getExtensionVersion()
            }
          }, 30000).then(function onSseInitSuccess(initResult) {
            serverCapabilities = initResult ? initResult.capabilities : null;
            sendRpcNotification('notifications/initialized', {});
            resolve(initResult);
          }).catch(function onSseInitFail(err) {
            isConnected = false;
            stop();
            reject(err);
          });
        }

        function processSseLines(linesArr) {
          for (var i = 0; i < linesArr.length; i++) {
            var rawLine = linesArr[i];
            var line = rawLine.trim();
            if (!line) {
              currentEventType = '';
              continue;
            }
            if (line.startsWith('event:')) {
              currentEventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              var dataContent = line.slice(5).trim();
              if (currentEventType === 'endpoint' || (!currentEventType && (dataContent.startsWith('/') || dataContent.startsWith('http')))) {
                if (dataContent.startsWith('http')) {
                  sseMessageEndpoint = dataContent;
                } else {
                  sseMessageEndpoint = parsedUrl.origin + dataContent;
                }
                if (!initStarted) {
                  beginSseInitialize();
                }
              } else {
                handleServerLine(dataContent);
              }
            }
          }
        }

        res.on('data', function handleSseChunk(chunk) {
          sseBuffer += sseDecoder.write(chunk);
          var lines = sseBuffer.split(/\r?\n/);
          sseBuffer = lines.pop();
          processSseLines(lines);
        });

        res.on('end', function handleSseEnd() {
          sseBuffer += sseDecoder.end();
          if (sseBuffer && sseBuffer.trim()) {
            processSseLines(sseBuffer.split(/\r?\n/));
          }
          clearTimeout(endpointWaitTimer);
          isConnected = false;
          notifyDisconnect('MCP SSE stream closed for "' + serverName + '"');
        });

        res.on('error', function handleSseErr(err) {
          clearTimeout(endpointWaitTimer);
          isConnected = false;
          recordStderr(err ? err.message : String(err));
          var keys = Object.keys(pendingRequests);
          for (var k = 0; k < keys.length; k++) {
            var req = pendingRequests[keys[k]];
            if (req.timer) clearTimeout(req.timer);
            req.reject(new Error('MCP SSE stream error: ' + (err ? err.message : 'unknown error')));
          }
          pendingRequests = {};
          notifyDisconnect('MCP SSE stream error: ' + (err ? err.message : 'unknown error'));
        });
      });

      sseReq.on('error', function handleInitialReqError(err) {
        reject(err);
      });

      sseReq.end();
    }

    return new Promise(ssePromise);
  }

  function startHttp() {
    function httpPromise(resolve, reject) {
      var httpUrl = config.url;
      if (!httpUrl) {
        reject(new Error('No URL specified for HTTP MCP server "' + serverName + '"'));
        return;
      }
      try {
        new URL(httpUrl);
      } catch (err) {
        reject(new Error('Invalid HTTP URL for "' + serverName + '": ' + err.message));
        return;
      }

      httpSessionId = null;
      isConnected = false;
      serverCapabilities = null;

      sendRpcRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'CodeRun-Agent',
          version: ev.getExtensionVersion()
        }
      }, 30000).then(function onHttpInitSuccess(initResult) {
        isConnected = true;
        serverCapabilities = initResult ? initResult.capabilities : null;
        sendRpcNotification('notifications/initialized', {});
        resolve(initResult);
      }).catch(function onHttpInitError(err) {
        var errMsg = (err && err.message) ? String(err.message) : String(err || '');
        var isUnsupportedInitialize = /method not found|-32601|unknown method/i.test(errMsg);
        if (!isUnsupportedInitialize) {
          isConnected = false;
          httpSessionId = null;
          reject(new Error('Failed to initialize HTTP MCP server "' + serverName + '": ' + errMsg));
          return;
        }
        // Fallback probe for legacy stateless HTTP endpoints that skip initialize
        sendRpcRequest('tools/list', {}, 15000).then(function onLegacyProbeSuccess() {
          isConnected = true;
          resolve({ legacyStatelessHttp: true });
        }).catch(function onLegacyProbeFail(probeErr) {
          isConnected = false;
          httpSessionId = null;
          reject(probeErr);
        });
      });
    }
    return new Promise(httpPromise);
  }

  function start() {
    stoppedByClient = false;
    stderrBuffer = [];
    if (transport === 'stdio') {
      return startStdio();
    } else if (transport === 'sse') {
      return startSse();
    } else if (transport === 'http') {
      return startHttp();
    }
    return Promise.reject(new Error('Unknown transport: ' + transport));
  }

  function listTools() {
    return sendRpcRequest('tools/list', {}, 30000);
  }

  function callTool(toolName, args) {
    return sendRpcRequest('tools/call', {
      name: toolName,
      arguments: args || {}
    }, 60000);
  }

  function stop() {
    stoppedByClient = true;
    isConnected = false;
    httpSessionId = null;
    if (readlineInterface) {
      try {
        readlineInterface.close();
      } catch (catchErr) { console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      readlineInterface = null;
    }

    if (proc) {
      var killedProc = proc;
      proc = null;
      try {
        if (killedProc.stdin) killedProc.stdin.end();
      } catch (stdinErr) { console.debug('[MCP] Stdin close fallback:', stdinErr ? stdinErr.message : stdinErr); }
      try {
        if (process.platform === 'win32' && killedProc.pid) {
          // Release the direct client if process-tree cleanup stalls.
          child_process.execFile('taskkill', ['/F', '/T', '/PID', String(killedProc.pid)],
            { timeout: 5000, windowsHide: true }, onMcpKillDone);
          function onMcpKillDone(error) {
            if (!error || killedProc.exitCode != null || killedProc.signalCode != null) return;
            console.warn('[MCP] Process tree cleanup failed', error.message);
            killedProc.kill('SIGTERM');
          }
        } else {
          killedProc.kill('SIGTERM');
        }
      } catch (catchErr) { console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
    }

    if (sseRes) {
      try {
        sseRes.destroy();
      } catch (sseResErr) { console.debug('[MCP] SSE response destroy fallback:', sseResErr ? sseResErr.message : sseResErr); }
      sseRes = null;
    }

    if (sseReq) {
      try {
        sseReq.destroy();
      } catch (catchErr) { console.debug('[MCP] Non-fatal fallback:', catchErr ? catchErr.message : catchErr); }
      sseReq = null;
    }

    var keys = Object.keys(pendingRequests);
    for (var i = 0; i < keys.length; i++) {
      var req = pendingRequests[keys[i]];
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error('MCP server was stopped'));
    }
    pendingRequests = {};
  }

  function getStatus() {
    return {
      name: serverName,
      transport: transport,
      connected: isConnected,
      capabilities: serverCapabilities,
      recentStderr: getRecentStderr()
    };
  }

  function getServerName() {
    return serverName;
  }

  function setDisconnectHandler(handler) {
    disconnectHandler = typeof handler === 'function' ? handler : null;
  }

  function setNotificationHandler(handler) {
    notificationHandler = typeof handler === 'function' ? handler : null;
  }

  return {
    start: start,
    listTools: listTools,
    callTool: callTool,
    stop: stop,
    getStatus: getStatus,
    getServerName: getServerName,
    setDisconnectHandler: setDisconnectHandler,
    setNotificationHandler: setNotificationHandler
  };
}
