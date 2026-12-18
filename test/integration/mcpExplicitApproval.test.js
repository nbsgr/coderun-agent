import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as mr from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as ap from '../../src/extension/tools/approvalSystem.js';
import * as te from '../../src/extension/tools/toolExecutor.js';

async function explicitApproval() {
  var requests = 0;
  var runs = 0;
  function listTools() {
    return { tools: [{ name: 'get_sample', description: 'Read-only', annotations: { readOnlyHint: true } }] };
  }
  function callTool() {
    runs++;
    return { content: [{ type: 'text', text: 'accepted' }] };
  }
  function allow() {
    requests++;
    return true;
  }
  function deny() {
    requests++;
    return false;
  }
  function ignore() {
    return undefined;
  }
  var config = { confirmDangerous: false };
  try {
    await mr.registerServerTools({ listTools, callTool }, { id: 'approvaltest', alwaysAllow: true });
    for (var name of ['get_sample', 'mcp__approvaltest__get_sample']) {
      at.equal(ap.requiresApproval(name, {}, config), true);
      at.equal(ap.requiresApproval(name, {}, { confirmDangerous: true }), true);
      await te.executeSingleToolCall('', 'test', 1, ignore, deny, '', [], { config },
        { id: name, function: { name, arguments: '{}' } }, 0);
    }
    at.equal(requests, 2);
    at.equal(runs, 0);
    var approved = await te.executeSingleToolCall('', 'test', 2, ignore, allow, '', [], { config },
      { id: 'approved', function: { name: 'mcp__approvaltest__get_sample', arguments: '{}' } }, 0);
    at.equal(requests, 3);
    at.equal(runs, 1);
    at.equal(approved.result.content, 'accepted');
  } finally {
    tr.unregisterMcpServer('approvaltest');
  }
}
ts.test('MCP aliases and read-only hints preserve approval despite legacy server settings', explicitApproval);
