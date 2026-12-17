// ==========================================
// VERIFY MCP DISCOVERY FAILURE AND STOP BARRIERS
// ==========================================
import * as gt from '../fixtures/subagents/createGate.js';
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as mt from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as mc from '../../src/extension/manager/mcp/mcpConfigService.js';
import * as cs from '../../src/extension/manager/mcp/mcpConnectionService.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';

async function verifyDiscovery() {
  var state = mc.getMcpRuntimeState();
  var cfg = { id: 'fixture' };
  var result = { tools: [{ name: 'one' }] };
  var pending = gt.createGate();
  var requests = 0;
  function listTools() {
    requests++;
    if (requests === 1) return result;
    if (requests === 2) throw new Error('offline');
    return pending.promise;
  }
  function stop() {
    pending.resolve(result);
  }
  var client = { listTools, stop };
  state.activeClients.fixture = client;
  await mt.registerServerTools(client, cfg);
  await at.rejects(mt.registerServerTools(client, cfg), /offline/);
  at.ok(tr.has('mcp__fixture__one'));
  var late = mt.registerServerTools(client, cfg);
  cs.stopServer(cfg.id);
  await at.rejects(late, /superseded/);
  at.equal(state.serverStatusMap.fixture.connected, false);
  at.equal(tr.has('mcp__fixture__one'), false);
}
ts.test('MCP refresh preserves tools on failure and cannot resurrect stopped clients', verifyDiscovery);
