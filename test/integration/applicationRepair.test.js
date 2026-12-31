// ==========================================
// OFFLINE MODEL, REAL WORKSPACE AND TEST PROCESS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as ar from '../../src/extension/agents/orchestration/agent.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as pm from '../../src/extension/tools/permissionModes.js';
import * as st from '../../src/extension/agents/state/agentState.js';

async function repair() {
  var root = await fs.mkdtemp(pt.join(os.tmpdir(), 'cr-repair-'));
  var previous = globalThis.fetch;
  var runner = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  var sessionId = 'attendance-repair';
  var calls = 0;
  var receipts = [];
  function record(type, data) {
    if (type === 'tool_result' && data.toolName === 'write_file') receipts.push(structuredClone(data.result));
  }
  async function flush() {}
  var command = { command: 'node --test attendance.test.cjs', is_interactive: false };
  var source = 'function total(records) { return records.filter(Boolean).length; }\nmodule.exports = total;';
  var script = [
    ['write_file', { file_path: 'attendance.cjs', content: 'function total(records) { return records.length; }\nmodule.exports = total;' }],
    ['run_terminal', command], null,
    ['write_file', { file_path: 'attendance.cjs', content: source }],
    ['run_terminal', command], null
  ];
  function receive(event) {
    if (event.type === 'request_diff') event.deferred.resolve({ accepted: true });
  }
  function allow(name) {
    return ['run_terminal', 'write_file'].includes(name);
  }
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    var action = script[calls++];
    var delta = { content: 'Finished.' };
    if (action) {
      delta = { tool_calls: [{ id: 'action' + calls, index: 0, type: 'function', function: {
        name: action[0], arguments: JSON.stringify(action[1])
      } }] };
    }
    var chunk = { choices: [{ index: 0, delta, finish_reason: action ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    await fs.writeFile(pt.join(root, 'attendance.test.cjs'), "require('node:assert/strict').equal(require('./attendance.cjs')([true,false,true]), 2);");
    tl.registerAllTools();
    globalThis.fetch = respond;
    pm.setPermissionMode(sessionId, 'autoEdit');
    var config = {
      provider: 'ollama', model: 'fixture-repair', contextWindow: 32768, enableTools: true, baseUrl: 'http://offline.invalid/v1'
    };
    var options = { sessionId, workspace: root, sendEvent: receive, askPermission: allow, signal: new AbortController(), journal: { record, flush } };
    var objective = 'Create attendance.cjs and run tests.';
    var failed = await ar.runAgent(objective, config, options);
    at.equal(calls, 3);
    at.equal(failed.taskStatus, 'verification_failed');
    at.equal(failed.done, false);
    at.equal(receipts.length, 1);
    var history = [{ role: 'user', content: objective }, { role: 'assistant', content: failed.content, completionEvidence: failed.completionEvidence }];
    var result = await ar.runAgent(null, config, { ...options, history, isContinuation: true });
    var evidence = result.completionEvidence;
    at.equal(calls, 6, JSON.stringify(evidence));
    at.equal(await fs.readFile(pt.join(root, 'attendance.cjs'), 'utf8'), source);
    at.equal(evidence.verification.checks[0].attempt, 2);
    at.equal(evidence.verification.checks[0].exitCode, 0);
    at.equal(evidence.taskStatus, 'completed', JSON.stringify(evidence));
    at.equal(receipts.length, 2);
    at.match(receipts[0].workspaceStamp, /^\d+\./);
    at.equal(receipts[1].workspaceStamp, new Map(evidence.fileStamps).get('attendance.cjs'));
    at.notEqual(receipts[0].workspaceStamp, receipts[1].workspaceStamp);
    at.equal(st.getState(sessionId), 'completed');
  } finally {
    globalThis.fetch = previous;
    if (runner) process.env.NODE_TEST_CONTEXT = runner;
    pm.setPermissionMode(sessionId, 'askFirst');
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function beforeRequest() {
  var sessionId = 'fixture-no-budget';
  var history;
  function receive(event) {
    if (event.type === 'chat_history_update') history = event.messages;
  }
  var result = await ar.runAgent('Read the fixture.', {
    provider: 'ollama', model: 'fixture-limit', contextWindow: 32768, tokenBudget: 1, baseUrl: 'http://offline.invalid/v1'
  }, { sessionId, workspace: '', sendEvent: receive, signal: new AbortController() });
  at.equal(result.taskStatus, 'blocked');
  at.equal(result.maxReached, false);
  at.equal(st.getState(sessionId), 'failed');
  at.equal(history.at(-1).role, 'assistant');
  at.match(history.at(-1).content, /token budget reached/);
  at.equal(result.completionEvidence.requests, 0);
}

ts.test('budget exhaustion before any request persists the reason without offering an iteration retry', beforeRequest);

ts.test('failed attendance check ends the turn and only explicit Continue runs the repair', repair);
