// ==========================================
// VS CODE DEVELOPMENT HOST SMOKE TEST
// ==========================================
var vs = require('vscode');
var at = require('node:assert/strict');

// Verify extension activation and command registration in a disposable profile.
async function run() {
  var extension = vs.extensions.getExtension('Bala-Siva-Ganesh.ai-agent');
  at.ok(extension, 'CodeRun must be loaded');
  await extension.activate();
  at.ok(extension.isActive);
  var commands = await vs.commands.getCommands(true);
  for (var command of ['coderun.openPanel', 'coderun.openSidebar', 'coderun.newChat']) {
    at.ok(commands.includes(command), 'Missing command ' + command);
  }
  await vs.commands.executeCommand('coderun.openPanel');
  await checkFallbackTerminals();
  console.log('[HOST] CodeRun activation, commands and panel launch passed');
}

async function checkFallbackTerminals() {
  var ss = await import('../../src/extension/manager/terminal/sessionStore.js');
  var br = await import('../../src/extension/manager/terminal/backgroundRunner.js');
  var fr = await import('../../src/extension/manager/terminal/foregroundRunner.js');
  var tm = await import('node:timers/promises');
  var sess = ss.getSession('smoke-terminal');
  var chunks = [];
  function receive(event) {
    if (event.type === 'terminal_output') chunks.push(event.chunk);
  }
  try {
    var params = { sess, sessionId: sess.id, cwd: vs.workspace.workspaceFolders[0].uri.fsPath,
      shellName: process.platform === 'win32' ? 'powershell' : 'bash', sendEvent: receive,
      command: 'node -e "console.log(12345); console.error(67890)"', timeout: 15 };
    for (var background of [false, true]) {
      chunks.length = 0;
      params.startedAt = Date.now();
      var result = background ? await br.runBackgroundExecution(params) : await fr.runChildProcessFallback(params);
      at.equal(result.exitCode, 0, result.stderr);
      at.match(chunks.join(''), /12345/);
      at.match(chunks.join(''), /67890/);
      var label = background ? 'CodeRun(BG) Output' : 'CodeRun(main) Output';
      for (var i = 0; i < 60 && !vs.window.activeTerminal?.name.startsWith(label); i++) await tm.setTimeout(100);
      at.ok(vs.window.activeTerminal?.name.startsWith(label), 'Missing visible ' + label);
      console.log('[HOST] Visible ' + label + ' and streaming stdout and stderr passed');
    }
    var tc = await import('../../src/extension/manager/terminal/terminalControls.js');
    var fs = require('node:fs/promises');
    var path = require('node:path');
    var file = path.join(params.cwd, 'coderun-smoke-server.cjs');
    var source = [
      "var http = require('node:http');",
      "function serve(request, response) { console.error('GET ' + request.url); response.end('ok'); }",
      "var server = http.createServer(serve);",
      "function ready() { console.log('http://127.0.0.1:' + server.address().port); }",
      "server.listen(0, '127.0.0.1', ready);"
    ];
    await fs.writeFile(file, source.join('\n'), { flag: 'wx' });
    try {
      params.command = 'node coderun-smoke-server.cjs';
      params.startedAt = Date.now();
      var server = await br.runBackgroundExecution(params);
      at.equal(server.status, 'running');
      at.ok(server.url, server.stderr);
      var response = await fetch(server.url + '/demo.html');
      at.equal(await response.text(), 'ok');
      for (var retry = 0; retry < 40 && !sess.lastBackgroundOutput.includes('GET /demo.html'); retry++) await tm.setTimeout(50);
      at.match(sess.lastBackgroundOutput, /GET \/demo\.html/);
      at.match(chunks.join(''), /GET \/demo\.html/);
      at.equal(ss.getBackgroundTaskStatus(server.taskId, sess.id).status, 'running');
      at.equal((await tc.stopBackgroundTask(server.taskId, sess.id)).success, true);
      at.equal(ss.getBackgroundTaskStatus(server.taskId, sess.id).status, 'cancelled');
      console.log('[HOST] Live server, late request output and targeted stop passed');
    } finally {
      await fs.unlink(file);
    }
  } finally {
    ss.removeSession(sess.id);
  }
}
module.exports = { run };
