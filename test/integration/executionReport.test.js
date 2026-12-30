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
    var evidence = { taskStatus: 'failed', reviewStatus: 'passed', requests: 76, tokens: 1770975,
      unresolved: [{ tool: 'delete_file', filePath: 'demo/form.html' }],
      items: [{ status: 'completed', description: '<svg> example' }],
      verification: { checks: [{ kind: 'browser', status: 'unavailable', attempt: 1 }] },
      estimatedInput: { system: 8306, mcp: 3026 } };
    er.render(body, evidence);
    er.render(body, evidence);
    at.equal(body.children.length, 1);
    var report = body.children[0];
    at.equal(report.tagName, 'DETAILS');
    at.equal(report.children[0].children[1].textContent, 'Failed');
    at.match(report.children[1].textContent, /Delete file .*demo\/form.html/);
    at.equal(report.children[2].children[1].children[0].textContent, 'Passed');
    at.equal(report.children[2].children[2].children[0].textContent, 'Unavailable');
    at.equal(report.children[3].children[0].textContent, 'Checklist · 1/1');
    at.equal(report.children[3].children[1].children[1].textContent, '<svg> example');
    at.equal(report.children[4].children[2].tagName, 'DETAILS');
  } finally {
    globalThis.document = saved;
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

ts.test('execution report groups blockers, checks, checklist and usage once', reportLayout);
ts.test('recoverable host errors leave active chat controls alone', intermediateErrors);
ts.test('trace merge drops host methods without losing data', traceSnapshot);
ts.test('only matching verified absence resolves an ordinary failed delete', verifiedAbsence);
