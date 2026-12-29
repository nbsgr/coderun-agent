// Exercise real MCP registration, policy dispatch and chat-scoped approvals.
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as mr from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as pm from '../../src/extension/tools/permissions.js';
import * as modes from '../../src/extension/tools/permissionModes.js';
import * as rt from '../../src/extension/agents/state/runtime.js';

async function checkMcpPermissions() {
  var parent = 'edge-parent';
  var child = 'edge-child';
  var server = 'subagentdocs';
  var alias = 'lookup_sample';
  var name = 'mcp__' + server + '__' + alias;
  var calls = 0;
  var prompts = 0;
  var sequence = 0;
  var agentIdentity = { parentSessionId: parent, agentType: 'subagent' };
  rt.initAgentIdentity(agentIdentity, child);
  function listTools() {
    return { tools: [{ name: alias, description: 'Lookup', annotations: { readOnlyHint: true } }] };
  }
  function callTool() {
    calls++;
    return { content: [{ type: 'text', text: 'found' }] };
  }
  async function reconnect() {
    tr.unregisterMcpServer(server);
    await mr.registerServerTools({ listTools, callTool }, { id: server });
    return true;
  }
  function ignore() {
    return undefined;
  }
  function deny() {
    prompts++;
    return false;
  }
  function changeArgs(tool, args) {
    args.query = 'different';
    return true;
  }
  var controller = new AbortController();
  function cancel() {
    controller.abort();
    return true;
  }
  async function run(id, tool, ask, signal) {
    var ctx = { config: {}, agentIdentity: id === child ? agentIdentity : null };
    var tc = { id: 'edge-' + ++sequence, function: { name: tool, arguments: '{}' } };
    var response = await te.executeSingleToolCall('', id, 1, ignore, ask, '', [], ctx, tc, 0, signal);
    return response.result;
  }
  try {
    await reconnect();
    var visible = [];
    for (var item of tr.getDefinitions({ agentType: 'subagent' })) visible.push(item.function.name);
    at.ok(visible.includes(name));
    for (var mode of ['askFirst', 'autoRead', 'autoEdit', 'fullAccess']) {
      at.ok(modes.setPermissionMode(parent, mode));
      for (var sid of [parent, child]) {
        for (var tool of [alias, name]) {
          var result = await run(sid, tool, deny);
          if (mode === 'fullAccess') at.equal(result.content, 'found');
          else at.equal(result.denied, true);
        }
      }
    }
    at.equal(prompts, 12);
    at.equal(calls, 4);
    pm.setAlwaysDecision(alias, 'deny', parent);
    at.equal((await run(child, name, deny)).denied, true);
    pm.resetChatDecisions(parent);
    modes.setPermissionMode(parent, 'askFirst');
    at.equal((await run(child, alias, reconnect)).denied, true);
    at.equal((await run(child, name, changeArgs)).denied, true);
    at.equal((await run(parent, alias, cancel, controller)).denied, true);
    at.equal(calls, 4);

    pm.setAlwaysDecision(alias, 'allow', child, {});
    at.equal(pm.getAlwaysDecision(name, child, {}), 'allow');
    var pending = pm.requestPermission(alias, { query: 'new' }, 'stale', null, child, parent);
    await reconnect();
    at.equal(pm.resolvePermission('stale', true, { always: true }, child), false);
    at.equal(await pending, false);
    at.equal(pm.getAlwaysDecision(name, child, {}), null);
    at.deepEqual(pm.listAlwaysDecisions(child), {});
    var other = pm.requestPermission(name, {}, 'other', null, child, parent);
    pm.setAlwaysDecision(alias, 'deny', parent);
    at.equal(pm.resolvePermission('other', true, { always: true }, child), false);
    at.equal(await other, false);
    at.equal(pm.getAlwaysDecision(name, child, {}), null);
  } finally {
    pm.cancelSessionPending(parent);
    pm.resetChatDecisions(parent);
    pm.resetChatDecisions(child);
    tr.unregisterMcpServer(server);
  }
}

ts.test('MCP permissions follow the chat mode and expire on reconnect, cancellation or a newer denial', checkMcpPermissions);
