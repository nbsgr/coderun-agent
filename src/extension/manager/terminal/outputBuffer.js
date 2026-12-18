// outputBuffer.js
// Provides ANSI stripping, bounded session output buffering, sleep helper, and execFile promises.
// Pure functions, traditional function declarations only.

import { execFile } from 'node:child_process';

// ==========================================
// OUTPUT BUFFERING & CHILD PROCESS PROMISE
// ==========================================

var MAX_SESSION_OUTPUT_CHARS = 500000;

export function appendCappedOutput(existing, chunk) {
  var incoming = String(chunk || '');
  if (incoming.length >= MAX_SESSION_OUTPUT_CHARS) {
    // Copy the suffix so a sliced string cannot retain the entire input buffer.
    return Buffer.from(incoming.slice(-MAX_SESSION_OUTPUT_CHARS), 'utf16le').toString('utf16le');
  }
  var remaining = MAX_SESSION_OUTPUT_CHARS - incoming.length;
  return String(existing || '').slice(-remaining) + incoming;
}

export function sleep(ms) {
  function onTimeout(resolve) {
    setTimeout(resolve, ms);
  }
  return new Promise(onTimeout);
}

export function stripAnsi(text) {
  if (!text) return '';
  return text
    .replace(/\x1B\]\d+(?:;[^\x1B]*)*(?:\x1B\\)/g, '')
    .replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1B\][^\x1B]*[\x07\x1B]/g, '')
    .replace(/\x07/g, '')
    .replace(/\x1B[\x5D\x5B][^\x1B]*[\x07\x5C]/g, '')
    .replace(/\x1B[\[\]()][0-9;]*[~A-Za-z]/g, '')
    .replace(/\x1B[\[\]()]/g, '')
    .replace(/\x1B[^\[\]()\s]/g, '')
    .replace(/\]633;/g, '')
    .replace(/\]133;/g, '')
    .replace(/\]633;d;([^\x07\x1B]+)/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function createExecFilePromise(shellExe, fullArgs, cwd, timeout, sess, onChunk) {
  function executeFilePromise(resolve) {
    var options = {
      cwd: cwd || undefined,
      timeout: (timeout || 30) * 1000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: Object.assign({}, process.env, { GIT_PAGER: 'cat', PAGER: 'cat' })
    };
    function onResult(error, cpStdout, cpStderr) {
      if (sess && sess.activeChildProcess === childProc) {
        sess.activeChildProcess = null;
      }
      if (error) {
        resolve({
          stdout: cpStdout || '',
          stderr: cpStderr || (error.killed ? 'Command timed out after ' + timeout + 's' : error.message),
          exitCode: error.code != null ? error.code : (error.killed ? -1 : 1)
        });
      } else {
        resolve({
          stdout: cpStdout || '',
          stderr: cpStderr || '',
          exitCode: 0
        });
      }
    }
    var childProc = execFile(shellExe, fullArgs, options, onResult);
    if (onChunk && childProc.stdout) {
      function onStdoutData(data) {
        onChunk(data.toString(), false);
      }
      childProc.stdout.on('data', onStdoutData);
    }
    if (onChunk && childProc.stderr) {
      function onStderrData(data) {
        onChunk(data.toString(), true);
      }
      childProc.stderr.on('data', onStderrData);
    }
    if (sess) {
      sess.activeChildProcess = childProc;
    }
  }
  return new Promise(executeFilePromise);
}
