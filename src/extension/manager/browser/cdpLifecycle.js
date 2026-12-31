// cdpLifecycle.js
// Manages Chromium CDP process startup, debug port readiness checks, and full cleanup.
// Pure functions, traditional function declarations only.

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import * as bi from './browserInstaller.js';
import * as cs from './cdpState.js';

// ==========================================
// CDP BROWSER PROCESS LIFECYCLE
// ==========================================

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

async function isPortResponsive(port) {
  if (!port) return false;
  try {
    var res = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(1500) });
    return Boolean(res && res.ok);
  } catch (err) {
    console.debug('[CDP BROWSER] Port check failed:', err.cause?.message || err.message);
    return false;
  }
}

export async function ensureBrowserRunning(headless) {
  var state = cs.getCdpState();
  if (state.browserProc && state.browserPort && await isPortResponsive(state.browserPort)) {
    return state.browserPort;
  }

  await disposeBrowser();

  var browserPath = bi.detectSystemBrowser();
  if (!browserPath) {
    throw new Error('No compatible Chromium browser (Chrome, Edge, or Brave) was found on your system.');
  }

  var port = await findFreePort();
  var userDir = path.join(os.tmpdir(), 'coderun_cdp_browser_' + Date.now());
  fs.mkdirSync(userDir, { recursive: true });
  state.tempUserDir = userDir;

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

  var proc = spawn(browserPath, args, { stdio: 'ignore', windowsHide: headless !== false });
  var launchError;
  function failed(error) { launchError = error; }
  proc.once('error', failed);
  state.headless = headless !== false;
  state.browserProc = proc;
  state.browserPort = port;

  var dirToCleanOnExit = userDir;
  proc.on('exit', function onBrowserExit() {
    if (state.browserProc === proc) {
      state.browserProc = null;
      state.browserPort = 0;
      state.pages = {};
      state.activePageId = null;
    }
    if (dirToCleanOnExit && state.tempUserDir !== dirToCleanOnExit) {
      try {
        fs.rmSync(dirToCleanOnExit, { recursive: true, force: true });
      } catch (rmErr) {
        console.debug('[CDP BROWSER] Deferred temp dir cleanup notice:', rmErr ? rmErr.message : rmErr);
      }
    }
  });

  var ready = false;
  // Allow a cold browser profile to initialize within the browser tool timeout.
  var deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (launchError || state.browserProc !== proc) break;
    await cs.sleep(200);
    if (await isPortResponsive(port)) {
      ready = true;
      break;
    }
  }

  if (!ready) {
    await disposeBrowser();
    if (launchError) throw launchError;
    throw new Error('Failed to start Chromium CDP browser session on port ' + port + (proc.exitCode === null ? ' before timeout' : ' (exit ' + proc.exitCode + ')'));
  }

  return port;
}

export async function disposeBrowser() {
  var state = cs.getCdpState();
  var pageIds = Object.keys(state.pages);
  for (var i = 0; i < pageIds.length; i++) {
    var ps = state.pages[pageIds[i]];
    if (ps && ps.ws) {
      try {
        ps.ws.close();
      } catch (wsErr) {
        console.debug('[CDP BROWSER] Error closing WebSocket:', wsErr ? wsErr.message : wsErr);
      }
    }
  }
  state.pages = {};
  state.activePageId = null;

  var hadProc = Boolean(state.browserProc);
  if (state.browserProc) {
    var procToKill = state.browserProc;
    state.browserProc = null;
    try {
      procToKill.kill();
    } catch (killErr) {
      console.debug('[CDP BROWSER] Error killing browser process:', killErr ? killErr.message : killErr);
    }
  }
  state.browserPort = 0;

  if (state.tempUserDir) {
    var dirToClean = state.tempUserDir;
    state.tempUserDir = null;
    if (!hadProc) {
      try {
        fs.rmSync(dirToClean, { recursive: true, force: true });
      } catch (rmErr) {
        console.debug('[CDP BROWSER] Deferred temp dir cleanup notice:', rmErr ? rmErr.message : rmErr);
      }
    }
  }
}
