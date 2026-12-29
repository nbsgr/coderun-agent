// Exercise mode selection through host IPC and actual tool dispatch.
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as tools from '../../src/extension/tools/tools.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as pm from '../../src/extension/tools/permissions.js';
import * as modes from '../../src/extension/tools/permissionModes.js';
import * as rt from '../../src/extension/agents/state/runtime.js';
import * as pc from '../../src/extension/controller/permissions/permissionController.js';

async function checkModes() {
  tools.registerAllTools();
  var workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cr-modes-')));
  var parent = 'mode-parent';
  var child = 'mode-child';
  rt.initAgentIdentity({ parentSessionId: parent, agentType: 'subagent' }, child);
  var prompts = 0;
  var calls = 0;
  var reviews = 0;
  var lastMode;
  function postMessage(message) {
    lastMode = message.mode;
    return Promise.resolve(true);
  }
  function select(mode, confirmed) {
    pc.handlePermissionMode({ conversationId: parent, mode, confirmed }, { postMessage });
    return lastMode;
  }
  function deny() {
    prompts++;
    return false;
  }
  function receive(event) {
    if (event.type === 'request_diff') {
      reviews++;
      event.deferred.resolve({ accepted: false });
    }
  }
  async function run(id, name, args) {
    var call = { id: 'mode-' + ++calls, function: { name, arguments: JSON.stringify(args) } };
    var response = await te.executeSingleToolCall(workspace, id, 1, receive, deny,
      '', [], { config: { confirmDangerous: false, enableTts: false } }, call, 0);
    return response.result;
  }
  try {
    async function* example() {
      yield { type: 'tool_result', tool: 'mcp__example__run', success: true, content: 'done' };
    }
    tr.register({ name: 'mcp__example__run', description: 'Sample MCP', handler: example, metadata: { category: 'mcp' },
      parameters: { type: 'object', properties: {} } });
    var file = { file_path: 'example.js', content: 'hello' };
    at.equal(select(), 'askFirst');
    at.equal((await run(parent, 'write', file)).denied, true);
    at.equal(prompts, 1);
    at.equal(modes.toolPolicy(parent, 'read', file, workspace), 'ask');
    at.equal(modes.toolPolicy(parent, 'get_current_datetime', {}, workspace), 'allow');
    at.equal((await run(parent, 'speak', { text: 'Status' })).muted, true);
    at.equal(select('autoRead'), 'autoRead');
    at.equal(modes.toolPolicy(parent, 'read', file, workspace), 'allow');
    at.equal(modes.toolPolicy(parent, 'list_directory', { folder_path: '.' }, workspace), 'allow');
    at.equal(modes.toolPolicy(child, 'write', file, workspace), 'ask');
    at.equal(modes.toolPolicy(parent, 'mcp__example__run', {}, workspace), 'ask');
    at.equal(select('autoEdit'), 'autoEdit');
    at.equal((await run(child, 'write', file)).success, true);
    at.equal(fs.readFileSync(path.join(workspace, file.file_path), 'utf8'), 'hello');
    at.equal(reviews, 0);
    at.equal(prompts, 1);
    at.equal(modes.toolPolicy(child, 'bash', { command: 'npm test' }, workspace), 'ask');
    at.equal(modes.toolPolicy(child, 'delete_file', file, workspace), 'ask');
    at.equal(modes.toolPolicy(child, 'read', file, workspace), 'allow');
    at.equal(select('fullAccess'), 'autoEdit');
    at.equal(select('fullAccess', true), 'fullAccess');
    at.equal(select('unknown'), 'fullAccess');
    at.equal(modes.ensurePermissionMode('other-chat'), 'askFirst');
    at.equal(modes.toolPolicy(child, 'bash', { command: 'npm test' }, workspace), 'allow');
    for (var command of ['npm test && echo extra', 'npm install', 'git push', 'npm test\nwhoami']) {
      at.equal(modes.toolPolicy(child, 'bash', { command }, workspace), 'allow');
    }
    at.equal(modes.toolPolicy(child, 'run_terminal', { command: 'npm test', cwd: 'sandbox' }, workspace), 'allow');
    for (var file_path of ['.env', 'src/.env.local', '.git/config', '../outside', 'private.key', 'package.json']) {
      at.equal(modes.toolPolicy(child, 'write', { file_path }, workspace), 'allow');
    }
    at.equal(modes.toolPolicy(parent, 'delete_file', file, workspace), 'allow');
    at.equal(modes.toolPolicy(child, 'mcp__example__run', {}, workspace), 'allow');
    at.equal((await run(child, 'mcp__example__run', {})).success, true);
    pm.setAlwaysDecision('write_file', 'deny', parent, file);
    at.equal((await run(child, 'write', file)).denied, true);
    pm.resetChatDecisions(parent);
    var pending = pm.requestPermission('delete_file', file, 'pending', null, child, parent);
    at.equal(select('readOnly'), 'fullAccess');
    at.equal(modes.setPermissionMode(parent, 'readOnly'), true);
    at.equal(await pending, false);
    pm.setAlwaysDecision('write', 'allow', child, file);
    at.equal((await run(child, 'write', file)).denied, true);
    at.equal((await run(parent, 'read', { file_path: 'example.js' })).success, true);
    for (var tool of ['run_terminal', 'sandbox', 'web_request', 'mcp__x__run', 'delete_folder', 'generate_image']) {
      at.equal(modes.toolPolicy(child, tool, {}, workspace), 'deny');
    }
    at.equal(prompts, 1);
  } finally {
    tr.unregister('mcp__example__run');
    pm.resetChatDecisions(child);
    pm.resetChatDecisions(parent);
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

ts.test('host modes govern tools, aliases, remembered decisions and live child restrictions', checkModes);
