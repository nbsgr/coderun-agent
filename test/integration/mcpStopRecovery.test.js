// ==========================================
// CHECK STOP BARRIERS DURING MCP TOOL FAILURE
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as mr from '../../src/extension/manager/mcp/mcpRecoveryService.js';
import * as mc from '../../src/extension/manager/mcp/mcpConfigService.js';
import * as cs from '../../src/extension/manager/mcp/mcpConnectionService.js';
import * as gt from '../fixtures/subagents/createGate.js';

async function checkStop() {
  var state = mc.getMcpRuntimeState();
  var gate;
  var connections = 0;
  async function callTool() {
    await gate.promise;
    throw new Error('socket hang up');
  }
  function connect() {
    connections++;
    return { success: false };
  }
  for (var all of [false, true]) {
    gate = gt.createGate();
    state.reconnectServerFn = connect;
    var pending = mr.callMcpToolWithRecovery({ callTool }, 'fixture', 'one', {});
    if (all) cs.stopAllServers();
    else cs.stopServer('fixture');
    gate.resolve();
    await at.rejects(pending, /socket hang up/);
    at.equal(connections, 0);
  }
}
ts.test('late transport errors cannot restart stopped MCP clients', checkStop);
