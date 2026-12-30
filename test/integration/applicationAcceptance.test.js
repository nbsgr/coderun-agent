// ==========================================
// LOCAL APPLICATION AND REVISION ACCEPTANCE FIXTURES
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as ht from 'node:http';
import * as ev from 'node:events';
import * as sv from '../../src/extension/manager/terminal/applicationServer.js';
import * as pc from '../../src/extension/manager/agent/projectChecks.js';
import * as we from '../../src/extension/manager/agent/workspaceEvidence.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';
import * as vl from '../../src/extension/manager/agent/verificationLedger.js';
import * as ar from '../../src/extension/agents/orchestration/agent.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as pm from '../../src/extension/tools/permissionModes.js';

async function server() {
  function serve(request, response) {
    response.end('<title>Attendance</title>');
  }
  var local = ht.createServer(serve);
  local.listen(0, '127.0.0.1');
  await ev.once(local, 'listening');
  try {
    var url = new URL('http://127.0.0.1:' + local.address().port + '/');
    await at.rejects(sv.checkPort(url.href, {}), /occupied/);
    await at.rejects(sv.checkPort('https://example.org:9000/', {}), /local HTTP/);
    var task = { status: 'running' };
    at.equal((await sv.waitForServer(url, task, {})).status, 'ready');
    at.equal((await sv.waitForServer(url, task, { signal: { stopped: true } })).status, 'cancelled');
    task.status = 'exited';
    at.equal((await sv.waitForServer(url, task, {})).status, 'exited');
  } finally {
    local.close();
    await ev.once(local, 'close');
  }
}

async function changes() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'cr-stamps-'));
  try {
    var file = pa.join(root, 'package.json');
    await fs.writeFile(file, JSON.stringify({ scripts: { build: 'vite build', test: 'jest', postinstall: 'unused', 'test:watch': 'jest --watch' } }));
    at.deepEqual(await pc.discover(root), ['npm run build', 'npm run test']);
    var ctx = { executionBudget: sb.create({}) };
    await we.capture(ctx, root, 'package.json');
    vl.record(ctx, 'run_terminal', { command: 'npm test' }, { exit_code: 0 }, 'succeeded', 'check');
    await we.refresh(ctx, root);
    at.equal(vl.summarize(ctx).passed, true);
    await fs.writeFile(file, '{}');
    await we.refresh(ctx, root);
    at.equal(vl.summarize(ctx).checks[0].status, 'stale');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function application() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'cr-build-'));
  var previous = globalThis.fetch;
  var sessionId = 'offline-calculator';
  var calls = 0;
  var source = 'export function sum(left, right) { return left + right; }';
  function receive(event) {
    if (event.type === 'request_diff') event.deferred.resolve({ accepted: true });
  }
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    calls++;
    var delta = { content: 'Wrote the function.' };
    if (calls === 1) {
      delta = { tool_calls: [{ id: 'calc', index: 0, type: 'function', function: {
        name: 'write_file', arguments: JSON.stringify({ file_path: 'sum.js', content: source })
      } }] };
    }
    var chunk = { choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    tl.registerAllTools();
    globalThis.fetch = respond;
    pm.setPermissionMode(sessionId, 'autoEdit');
    var result = await ar.runAgent('Create sum.js with an addition function. Do not run tests.', {
      provider: 'ollama', model: 'fixture', contextWindow: 32768, enableTools: true, baseUrl: 'http://offline.invalid/v1'
    }, { sessionId, workspace: root, sendEvent: receive, signal: new AbortController() });
    at.equal(await fs.readFile(pa.join(root, 'sum.js'), 'utf8'), source);
    at.equal(result.completionEvidence.taskStatus, 'completed_unverified');
    at.equal(result.completionEvidence.verified, false);
    at.equal(calls, 2);
  } finally {
    globalThis.fetch = previous;
    pm.setPermissionMode(sessionId, 'askFirst');
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('server readiness respects ownership, occupied ports, exit and cancellation', server);
ts.test('safe project check discovery and external edit invalidation', changes);
ts.test('offline agent writes a real module and reports skipped verification', application);
