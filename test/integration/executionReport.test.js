// ==========================================
// REVIEW RETRIES, REPORTS AND TRACE SNAPSHOTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as en from '../helpers/testEnv.js';
import * as er from '../../src/UI/manager/chats/executionReport.js';
import * as se from '../../src/UI/manager/chats/chatStreamEngine.js';
import * as ml from '../../src/extension/manager/agent/mutationLedger.js';
import * as fi from '../../src/extension/tools/fs/getFileInfo.js';
import * as tr from '../../src/extension/manager/traces/traceRedactor.js';
import * as mt from '../../src/extension/manager/subagents/mergeChildTrace.js';

function reportLayout() {
  var saved = globalThis.document;
  globalThis.document = { createElement: en.createVmMockElement };
  try {
    var body = en.createVmMockElement('div');
    var evidence = { taskStatus: 'verification_failed', reviewStatus: 'passed', requests: 76, tokens: 1770975,
      toolCalls: [
        { name: 'read_file', status: 'succeeded' },
        { name: 'readPage', status: 'failed' },
        { name: 'run_terminal', status: 'passed' }
      ],
      items: [{ status: 'completed', description: '<svg> example' }],
      estimatedInput: { system: 8306, mcp: 3026 } };
    er.render(body, evidence);
    er.render(body, evidence);
    at.equal(body.children.length, 1);
    var report = body.children[0];
    at.equal(report.tagName, 'DETAILS');
    at.equal(report.children[0].children[0].textContent, 'Execution report');
    at.equal(report.children[0].children[1].textContent, '3 tools');
    var tools = report.children[1];
    at.equal(tools.children[0].textContent, 'Tools · 3');
    at.equal(tools.children[1].children[0].children[0].textContent, 'Passed');
    at.equal(tools.children[1].children[0].children[1].textContent, 'read_file');
    at.equal(tools.children[1].children[1].children[0].textContent, 'Failed');
    at.equal(tools.children[1].children[1].children[1].textContent, 'readPage');
    at.equal(tools.children[1].children[2].children[0].textContent, 'Passed');
    at.equal(tools.children[1].children[2].children[1].textContent, 'run_terminal');
    at.equal(report.children[2].children[0].textContent, 'Checklist · 1/1');
    at.equal(report.children[2].children[1].children[1].textContent, '<svg> example');
    at.equal(report.children[3].children[0].textContent, 'Usage');
    at.equal(report.children[3].children[2].tagName, 'DETAILS');

    // Legacy saved runs fall back to tool calls collected from chat history.
    var history = en.createVmMockElement('div');
    er.render(history, { taskStatus: 'completed', verified: true, requests: 1, tokens: 420 }, null,
      { toolCalls: [{ name: 'search_files', status: 'success' }] });
    at.equal(history.children.length, 1);
    at.equal(history.children[0].children[0].children[1].textContent, '1 tool');
    at.equal(history.children[0].children[1].children[0].textContent, 'Tools · 1');
    at.equal(history.children[0].children[1].children[1].children[0].children[0].textContent, 'Passed');
    at.equal(history.children[0].children[1].children[1].children[0].children[1].textContent, 'search_files');
    at.equal(history.children[0].children[2].children[0].textContent, 'Usage');

    // Clean runs with no tools or checklist still show the report persistently.
    var emptyRun = en.createVmMockElement('div');
    er.render(emptyRun, { taskStatus: 'completed', verified: true });
    at.equal(emptyRun.children.length, 1);
    at.equal(emptyRun.children[0].children[0].children[1].textContent, '0 tools');
    at.equal(emptyRun.children[0].children[1].children[1].textContent, 'No tools called');
    at.equal(emptyRun.children[0].children[2].children[1].textContent, 'No usage recorded');
  } finally {
    globalThis.document = saved;
  }
}

function liveReport() {
  var savedDocument = globalThis.document;
  var savedWindow = globalThis.window;
  var savedStorage = globalThis.localStorage;
  function getItem() { return null; }
  function noop() {}
  try {
    globalThis.window = { VSCODE_API: {} };
    globalThis.localStorage = { getItem };
    globalThis.document = { createElement: en.createVmMockElement };
    var body = en.createVmMockElement('div');
    var chat = { convId: 'report', S: { botBody: body, isStreaming: true, fullThinking: 'complete' }, onStreamEnd: noop };
    var status = { type: 'agent_status', status: 'preparing_report', sessionId: 'report' };
    se.handleActiveChatStream(chat, { ...status, sessionId: 'other' });
    at.equal(body.children.length, 0);
    se.handleActiveChatStream(chat, status);
    se.handleActiveChatStream(chat, status);
    at.equal(body.children.length, 1);
    at.ok(body.querySelector('.cr-report-loading').querySelector('.cr-report-spinner'));
    var evidence = { toolCalls: [{ name: 'read_file', status: 'passed' }] };
    se.handleActiveChatStream(chat, { type: 'stream_end', sessionId: 'report', completionEvidence: evidence });
    at.equal(body.querySelector('.cr-report-loading'), null);
    at.ok(body.querySelector('.cr-report-live'));
    at.equal(body.querySelector('.cr-execution-report').open, false);
    at.equal(body.children.length, 1);
    var history = en.createVmMockElement('div');
    er.render(history, evidence);
    at.equal(history.querySelector('.cr-report-live'), null);
    at.equal(history.querySelector('.cr-report-spinner'), null);
    var interrupted = en.createVmMockElement('div');
    chat.S.botBody = interrupted;
    chat.S.isStreaming = true;
    se.handleActiveChatStream(chat, status);
    se.setStreaming(chat, false);
    at.equal(interrupted.children.length, 0);
    er.prepare(interrupted);
    er.render(interrupted, null);
    at.equal(interrupted.children.length, 0);
  } finally {
    globalThis.document = savedDocument;
    globalThis.window = savedWindow;
    globalThis.localStorage = savedStorage;
  }
}

function intermediateErrors() {
  var body = en.createVmMockElement('div');
  var chat = { convId: 'tour', S: { isStreaming: true, runId: 'current', botBody: body } };
  for (var type of ['agent_error', 'error']) {
    se.handleActiveChatStream(chat, { type, runId: 'current', message: 'Retrying' });
    at.equal(chat.S.isStreaming, true);
    at.equal(body.children.length, 0);
  }
}

function traceSnapshot() {
  function shellHelper() { return 'shell'; }
  var metadata = Object.create({ inherited: shellHelper });
  metadata.callback = shellHelper;
  metadata.data = ['kept', shellHelper];
  var snapshot = tr.redactSensitiveData({ steps: [{ stepIndex: 1, metadata }] });
  var merged = mt.mergeChildTrace({ steps: [] }, snapshot);
  at.deepEqual(merged.steps[0].metadata, { data: ['kept', undefined] });
  at.equal(metadata.callback, shellHelper);
}

async function verifiedAbsence() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'cleanup-evidence-'));
  try {
    var ctx = {};
    var args = { file_path: 'form.html' };
    ml.observe(ctx, 'delete_file', args, { success: false }, 'delete', true, false);
    ml.observe(ctx, 'get_file_info', args, { success: false, message: 'Path not found' }, 'unverified', false, false);
    at.equal(ml.unresolved(ctx).length, 1);
    var result;
    for await (var event of fi.getFileInfoTool(args, { workspace: root })) result = event;
    at.equal(result.info.exists, false);
    ml.observe(ctx, 'get_file_info', { file_path: 'other.html' }, result, 'other', false, false);
    at.equal(ml.unresolved(ctx).length, 1);
    ml.observe(ctx, 'get_file_info', args, result, 'confirmed', false, false);
    at.equal(ml.unresolved(ctx).length, 0);
    at.equal(ctx.mutations[0].succeeded, false);
    at.equal(ctx.mutations[0].resolvedBy, 'confirmed');
    for (var failure of [{ denied: true }, { unknownOutcome: true }]) {
      ml.observe(ctx, 'delete_file', args, { success: false, ...failure }, 'failed', true, false);
      ml.observe(ctx, 'get_file_info', args, result, 'confirmed', false, false);
    }
    at.equal(ml.unresolved(ctx).length, 2);
  } finally {
    await fs.rmdir(root);
  }
}

ts.test('live report replaces a single scoped spinner and skips animation in history', liveReport);
ts.test('execution report groups blockers, checks, checklist and usage once', reportLayout);
ts.test('recoverable host errors leave active chat controls alone', intermediateErrors);
ts.test('trace merge drops host methods without losing data', traceSnapshot);
ts.test('only matching verified absence resolves an ordinary failed delete', verifiedAbsence);
