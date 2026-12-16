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
  console.log('[HOST] CodeRun activation, commands and panel launch passed');
}
module.exports = { run };
