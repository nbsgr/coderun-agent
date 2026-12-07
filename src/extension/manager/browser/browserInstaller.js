// browserInstaller.js
// Detects system Chromium executables and manages local Puppeteer Chromium installation.
// Pure functions, traditional function declarations only.

import { existsSync, mkdirSync, readdirSync } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';

var browserInstallPromise = null;

// ==========================================
// CHROMIUM DISCOVERY & LOCAL INSTALLER
// ==========================================

// Recursively locate cached Chromium executable under ~/.coderun/browser
function findCoderunBrowserExecutable() {
  var browserDir = path.join(os.homedir(), '.coderun', 'browser');
  if (!existsSync(browserDir)) return '';

  function searchDir(dir, depth) {
    if (depth > 5) return '';
    try {
      var entries = readdirSync(dir, { withFileTypes: true });
      for (var i = 0; i < entries.length; i++) {
        var ent = entries[i];
        var full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          var found = searchDir(full, depth + 1);
          if (found) return found;
        } else if (ent.isFile()) {
          if (process.platform === 'win32' && (ent.name.toLowerCase() === 'chrome.exe' || ent.name.toLowerCase() === 'chromium.exe')) {
            return full;
          }
          if (process.platform !== 'win32' && (ent.name === 'chrome' || ent.name === 'chromium')) {
            return full;
          }
        }
      }
    } catch (catchErr) {
      console.debug('[BROWSER INSTALLER] Scan notice:', catchErr ? catchErr.message : catchErr);
    }
    return '';
  }

  return searchDir(browserDir, 0);
}

// Detect user-installed Chrome, Edge, Brave, or cached Chromium binary
export function detectSystemBrowser() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH && existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  // Check user-accessible local browser cache first
  var localBrowser = findCoderunBrowserExecutable();
  if (localBrowser) {
    return localBrowser;
  }

  var candidates = [];
  if (process.platform === 'win32') {
    candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
    ];
  } else if (process.platform === 'darwin') {
    candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ];
  } else {
    candidates = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/usr/bin/brave-browser',
      '/snap/bin/chromium'
    ];
  }

  for (var i = 0; i < candidates.length; i++) {
    if (existsSync(candidates[i])) {
      return candidates[i];
    }
  }
  return '';
}

// Build shell-safe @puppeteer/browsers install command for the given platform
export function buildBrowserInstallCommand(browserDir, platform) {
  var npxCmd = platform === 'win32' ? 'npx.cmd' : 'npx';
  var quotedBrowserDir = platform === 'win32'
    ? '"' + browserDir + '"'
    : "'" + String(browserDir).replace(/'/g, "'\\''") + "'";
  return npxCmd + ' @puppeteer/browsers install chrome@stable --path ' + quotedBrowserDir;
}

// Ensure a Chromium executable is available locally, installing if missing
export function ensureLocalBrowserInstalled() {
  var existing = detectSystemBrowser();
  if (existing) {
    return Promise.resolve(existing);
  }

  if (browserInstallPromise) {
    return browserInstallPromise;
  }

  browserInstallPromise = new Promise(function setupBrowser(resolve, reject) {
    var browserDir = path.join(os.homedir(), '.coderun', 'browser');
    try {
      if (!existsSync(browserDir)) {
        mkdirSync(browserDir, { recursive: true });
      }
    } catch (catchErr) {
      console.debug('[BROWSER INSTALLER] Directory notice:', catchErr ? catchErr.message : catchErr);
    }

    console.log('[MCP MANAGER] No system browser detected. Installing Chromium into ' + browserDir + ' in background...');
    var installCommand = buildBrowserInstallCommand(browserDir, process.platform);
    var child = spawn(installCommand, { shell: true, stdio: ['ignore', 'ignore', 'pipe'] });
    var installErrorOutput = '';
    child.stderr.on('data', function collectInstallError(chunk) {
      installErrorOutput += String(chunk);
      if (installErrorOutput.length > 4000) {
        installErrorOutput = installErrorOutput.slice(-4000);
      }
    });

    function onChildClose(exitCode) {
      var installed = findCoderunBrowserExecutable();
      if (installed) {
        console.log('[MCP MANAGER] Successfully installed local Chromium to: ' + installed);
        browserInstallPromise = null;
        resolve(installed);
      } else {
        var failureMessage = 'Local Chromium installation failed or executable was not found (exit code ' + exitCode + '). ' + (installErrorOutput.trim() || 'No installer error output was captured.');
        console.warn('[MCP MANAGER] ' + failureMessage);
        browserInstallPromise = null;
        reject(new Error(failureMessage));
      }
    }

    function onChildError(err) {
      console.warn('[MCP MANAGER] Failed to install local Chromium:', err.message);
      browserInstallPromise = null;
      reject(err);
    }

    child.on('close', onChildClose);
    child.on('error', onChildError);
  });

  return browserInstallPromise;
}
