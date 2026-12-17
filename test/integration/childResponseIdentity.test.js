// ==========================================
// CHILD RESPONSE IDENTITY AND CACHE ORDER
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as de from '../../src/extension/agents/subagents/delegationEngine.js';
import * as sr from '../../src/extension/manager/subagents/subagentRegistry.js';
import * as uh from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as vp from '../../src/extension/manager/chats/commit/verifyToolPairs.js';
import * as ss from '../../src/UI/manager/subagents/subagentStorage.js';

async function checkResponseIdentity() {
  var messages = [];
  var registry = sr.getRegistryState().subagents;
  var context = { journal: {} };
  function accept() {
    return true;
  }
  try {
    for (var sid of ['one', 'two']) {
      registry['parent:worker'] = { sessionId: sid, agentId: 'worker',
        result: { agentId: 'worker', status: 'completed', success: true, content: sid + ' answer' } };
      await de.waitForPendingSubagents([{ id: 'worker' }], 'parent', accept, messages, accept, null, context);
    }
    var rows = [];
    for (var message of messages) {
      if (message.role !== 'user') rows.push(message);
    }
    vp.verifyToolPairs(rows, { calls: new Map(), results: new Map() });
    uh.seedImmutableUiHistory(context, []);
    uh.syncImmutableUiHistory(context, rows, rows);
    at.equal(context.immutableUiMessages.length, 4);
    at.match(context.immutableUiMessages[1].content, /one answer/);
    at.match(context.immutableUiMessages[3].content, /two answer/);
  } finally {
    delete registry['parent:worker'];
  }
}

function checkCache() {
  var stale = { sessionId: 'sid', agentId: 'worker', status: 'running', steps: [] };
  var fresh = { ...stale, status: 'completed', steps: [{ stepIndex: 1 }] };
  ss.setStorageItem('coderun_subagents_parent', JSON.stringify([{ ...fresh, trace: fresh }]));
  ss.setStorageItem('coderun_subagent_traces_parent', JSON.stringify([stale]));
  var row = ss.getSubagentListForSession('parent')[0];
  at.equal(row.status, 'completed');
  at.equal(row.trace.steps.length, 1);
}

ts.test('reused worker names preserve both synthetic responses in parent history', checkResponseIdentity);
ts.test('cached running trace cannot replace a complete host result', checkCache);
