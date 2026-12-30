// ==========================================
// BOUNDED WORKSPACE COMMANDS
// ==========================================
import sp from 'cross-spawn';
import * as cp from 'node:child_process';
import * as pa from 'node:path';

export function resolveArgs(hook, ctx) {
  var file = ctx.file || '';
  var values = { workspace: ctx.workspace, file, fileName: pa.basename(file), fileDir: pa.dirname(file),
    relativeFile: file ? pa.relative(ctx.workspace, file) : '', extension: pa.extname(file),
    toolName: ctx.toolName || '', event: hook.event, sessionId: ctx.sessionId, agentName: ctx.agentName || 'Main Agent',
    timestamp: new Date().toISOString() };
  function expand(match, key) {
    return values[key] || '';
  }
  var args = [];
  for (var arg of hook.args) args.push(arg.replace(/\$\{(\w+)\}/g, expand));
  return args;
}

export function stopped(ctx) {
  return ctx.signal?.aborted || ctx.signal?.stopped || ctx.signal?.signal?.aborted;
}

// AbortController, AbortSignal and legacy stop flags are all used by the agent.
export function watch(ctx, cancel) {
  var signal = ctx.signal?.signal || ctx.signal;
  var poll;
  function check() {
    if (stopped(ctx)) cancel();
  }
  function remove() {
    signal?.removeEventListener?.('abort', cancel);
    clearInterval(poll);
  }
  if (ctx.signal) {
    signal?.addEventListener?.('abort', cancel, { once: true });
    poll = setInterval(check, 75);
    if (stopped(ctx)) {
      remove();
      cancel();
    }
  }
  return remove;
}

export async function untilStopped(ctx, pending) {
  var remove;
  function cancelled(resolve) {
    function stop() { resolve(undefined); }
    remove = watch(ctx, stop);
  }
  try {
    return await Promise.race([pending, new Promise(cancelled)]);
  } finally {
    remove();
  }
}

export function execute(hook, ctx, args) {
  function start(resolve) {
    var windows = process.platform === 'win32';
    var child = sp(hook.command, args, { cwd: ctx.workspace, windowsHide: true, shell: false,
      detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    var output = '';
    var reason;
    var finished = false;
    var remove;
    function append(data) {
      output = (output + data.toString()).slice(-4096);
    }
    function close(code) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      remove?.();
      if (!reason && stopped(ctx)) reason = 'cancelled';
      resolve({ status: reason || (code === 0 ? 'passed' : 'failed'), code,
        output: output.replace(/(bearer\s+|(?:token|password|secret|api[_-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]') });
    }
    function fail(error) {
      append(error.message);
      close(null);
    }
    function terminate(status) {
      if (finished || reason) return;
      reason = status;
      if (!child.pid) return close(null);
      // An inherited output pipe can stay open after the command has exited.
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (windows && (child.exitCode !== null || child.signalCode !== null)) return close(child.exitCode);
      if (windows) {
        cp.execFile(pa.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, timeout: 3000 }, function fallback(error) {
            if (error && !finished) child.kill();
          });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
      }
    }
    function timeout() { terminate('timeout'); }
    function cancel() { terminate('cancelled'); }
    var timer = setTimeout(timeout, hook.timeoutMs);
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.once('error', fail);
    child.once('close', close);
    remove = watch(ctx, cancel);
  }
  if (stopped(ctx)) return Promise.resolve({ status: 'cancelled', output: '' });
  return new Promise(start);
}
