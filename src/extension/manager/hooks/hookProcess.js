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

export function execute(hook, ctx, args) {
  function start(resolve) {
    var windows = process.platform === 'win32';
    var child = sp(hook.command, args, { cwd: ctx.workspace, windowsHide: true, shell: false,
      detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    var output = '';
    var reason;
    var finished = false;
    function append(data) {
      output = (output + data.toString()).slice(-4096);
    }
    function close(code) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(poll);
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
      if (!child.pid) return;
      if (windows) {
        cp.execFile(pa.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true }, function fallback(error) {
            if (error && !finished) child.kill();
          });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
      }
    }
    function timeout() { terminate('timeout'); }
    function check() { if (stopped(ctx)) terminate('cancelled'); }
    var timer = setTimeout(timeout, hook.timeoutMs);
    var poll = setInterval(check, 100);
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.once('error', fail);
    child.once('close', close);
  }
  if (stopped(ctx)) return Promise.resolve({ status: 'cancelled', output: '' });
  return new Promise(start);
}
