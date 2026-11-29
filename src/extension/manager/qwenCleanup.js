// One-time cleanup for credentials and temporary profiles from the retired browser-session provider.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

var DONE_FLAG = 'coderun.qwenDataPurged.v1';
var SECRET_KEYS = ['coderun.apiKey.qwen'];
var STATE_KEYS = ['coderun.qwenFallbackCookie', 'qwen-coderun.fallbackCookie', 'qwen_chat_sessions'];
var COOKIE_FILE_NAME = 'qwen_extracted_cookie.txt';
var TEMP_PROFILE_RE = /^coderun_qwen_(login|captcha)_(\d{10,})$/;
var STALE_PROFILE_MS = 60 * 60 * 1000;

function candidateStorageRoots(context, options) {
  if (options && Array.isArray(options.globalStorageRoots)) {
    return options.globalStorageRoots;
  }

  var roots = [];
  if (context && context.globalStorageUri && context.globalStorageUri.fsPath) {
    roots.push(path.dirname(context.globalStorageUri.fsPath));
  }

  var appData = process.env.APPDATA || '';
  var editors = ['Code', 'Code - Insiders', 'VSCodium'];
  for (var i = 0; i < editors.length; i++) {
    if (appData) {
      roots.push(path.join(appData, editors[i], 'User', 'globalStorage'));
    }
  }
  return roots;
}

function addError(result, label, err) {
  result.errors.push(label + ': ' + err.message);
}

function removeCookieFiles(roots, result) {
  var seen = {};
  for (var i = 0; i < roots.length; i++) {
    var filePath = path.join(roots[i], COOKIE_FILE_NAME);
    if (seen[filePath]) continue;
    seen[filePath] = true;
    try {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true });
        result.filesRemoved++;
      }
    } catch (err) {
      addError(result, 'cookie file', err);
    }
  }
}

function removeStaleTempProfiles(tmpDir, nowMs, result) {
  var names;
  try {
    names = fs.readdirSync(tmpDir);
  } catch (err) {
    addError(result, 'temporary directory listing', err);
    return;
  }

  for (var i = 0; i < names.length; i++) {
    var match = TEMP_PROFILE_RE.exec(names[i]);
    if (!match) continue;

    var fullPath = path.join(tmpDir, names[i]);
    try {
      var info = fs.lstatSync(fullPath);
      if (info.isSymbolicLink() || !info.isDirectory()) continue;
      if (nowMs - Number(match[2]) < STALE_PROFILE_MS) {
        result.pending++;
        continue;
      }
      fs.rmSync(fullPath, { recursive: true, force: true });
      result.tempProfilesRemoved++;
    } catch (err) {
      addError(result, 'temporary profile', err);
    }
  }
}

export async function purgeRetiredQwenData(context, options) {
  var result = {
    skipped: false,
    secretsRemoved: 0,
    stateKeysCleared: 0,
    filesRemoved: 0,
    tempProfilesRemoved: 0,
    pending: 0,
    errors: []
  };

  if (!context || !context.globalState || !context.secrets) {
    result.skipped = true;
    return result;
  }
  if (context.globalState.get(DONE_FLAG)) {
    result.skipped = true;
    return result;
  }

  var opts = options || {};
  var nowMs = typeof opts.now === 'number' ? opts.now : Date.now();
  var tmpDir = opts.tmpDir || os.tmpdir();

  for (var s = 0; s < SECRET_KEYS.length; s++) {
    try {
      await context.secrets.delete(SECRET_KEYS[s]);
      result.secretsRemoved++;
    } catch (err) {
      addError(result, 'secret', err);
    }
  }

  for (var k = 0; k < STATE_KEYS.length; k++) {
    try {
      if (context.globalState.get(STATE_KEYS[k]) !== undefined) {
        await context.globalState.update(STATE_KEYS[k], undefined);
        result.stateKeysCleared++;
      }
    } catch (err) {
      addError(result, 'stored state', err);
    }
  }

  removeCookieFiles(candidateStorageRoots(context, opts), result);
  removeStaleTempProfiles(tmpDir, nowMs, result);

  if (result.errors.length === 0 && result.pending === 0) {
    try {
      await context.globalState.update(DONE_FLAG, true);
    } catch (err) {
      addError(result, 'cleanup completion flag', err);
    }
  }

  return result;
}
