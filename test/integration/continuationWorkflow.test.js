// ==========================================
// OFFLINE MULTI-PROVIDER WORKFLOW WITH REAL TOOL EXECUTION
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as vs from 'vscode';
import * as ar from '../../src/extension/agents/orchestration/agent.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as cs from '../../src/extension/agents/config/constants.js';
import * as ft from '../../src/extension/providers/recovery/resolveFallbackTarget.js';
import * as pr from '../../src/extension/providers/recovery/projectContinuation.js';
import * as tr from '../../src/extension/manager/agent/taskRecord.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';

var destination = { provider: 'ollama', apiType: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'fixture-target' };

function get(key, fallback) {
  if (key === cs.STORAGE_KEYS.PROVIDER_CONFIGS) return JSON.stringify({ ollama: destination });
  return fallback;
}

function inspect(key) {
  if (key === 'providerFallback') return { globalValue: 'automatic' };
  if (key === 'fallbackTargets') return { globalValue: [destination] };
}

async function workflow() {
  var folder = await fs.mkdtemp(pt.join(os.tmpdir(), 'cr-handoff-'));
  var previous = globalThis.fetch;
  var configuration = vs.workspace.getConfiguration;
  var context = { globalState: { get } };
  var requests = [];
  var reads = 0;
  function settings() {
    return { ...configuration(), inspect };
  }
  function receive(event) {
    if (event.type === 'tool_result' && event.tool === 'read_file') reads++;
  }
  function allow(name) {
    return name === 'read_file';
  }
  async function respond(url, options) {
    if (!options?.body || !String(url).includes('chat/completions')) return new Response('{}');
    var body = JSON.parse(options.body);
    requests.push(body);
    if (requests.length === 2) return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
    var delta = { content: 'The file contains unique-content-21.' };
    if (requests.length === 1) {
      delta = { tool_calls: [{ id: 'single', index: 0, type: 'function', function: {
        name: 'read_file', arguments: '{"file_path":"fixture.txt"}'
      } }] };
    }
    var chunk = { choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  try {
    await fs.writeFile(pt.join(folder, 'fixture.txt'), 'unique-content-21');
    vs.workspace.getConfiguration = settings;
    globalThis.fetch = respond;
    tl.registerAllTools();
    var source = { provider: 'ollama', model: 'fixture-source', baseUrl: 'https://offline.invalid/v1', apiType: 'openai',
      enableTools: true, contextWindow: 32768, requestBudget: 3 };
    at.equal(await ft.resolve(context, { ...destination, baseUrl: 'https://elsewhere.invalid' }, source), undefined);
    var result = await ar.runAgent('Read fixture.txt', source, { workspace: folder, sessionId: 'handoff-test',
      extensionContext: context, sendEvent: receive, askPermission: allow, signal: new AbortController() });
    at.equal(requests.length, 3);
    at.equal(requests[2].model, destination.model);
    at.match(JSON.stringify(requests[2].messages), /unique-content-21/);
    at.equal(reads, 1);
    at.equal(result.completionEvidence.requests, 3);
    at.equal(result.done, true);
  } finally {
    globalThis.fetch = previous;
    vs.workspace.getConfiguration = configuration;
    await fs.rm(folder, { recursive: true, force: true });
  }
}

function recovery() {
  var ctx = { isContinuation: true, failedMutations: [], executionBudget: sb.create({}) };
  var rows = [{ role: 'user', content: 'Record attendance' }, { role: 'assistant', thinking: 'private',
    tool_calls: [{ id: 'write', function: { name: 'mcp__school__submit', arguments: '{"id":1}' } }] },
  { role: 'tool', tool_call_id: 'write', result: { status: 'interrupted' } }];
  tr.restore(ctx, rows);
  at.equal(ctx.executionBudget.unknown.size, 1);
  at.match(tr.reminder(ctx), /unknown/);
  at.equal(pr.project(rows, 2)[1].thinking, undefined);
  at.equal(rows[1].thinking, 'private');
}

ts.test('approved quota handoff preserves the completed read exactly once', workflow);
ts.test('explicit continuation conservatively restores uncertain external actions', recovery);
