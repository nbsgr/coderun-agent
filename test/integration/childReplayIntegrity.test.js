// ==========================================
// PRESERVE CHILD REASONING AND UNFINISHED REQUESTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as rs from '../../src/extension/manager/subagents/restoreChildSession.js';
import * as ui from '../../src/UI/manager/subagents/subagentCards.js';
import * as pe from '../../src/extension/repository/subagents/preferChildEvidence.js';

// Split both delimiters. Verify parsed content and the original trace stay independent.
function checkReplay() {
  var events = [];
  for (var content of ['<thi', 'nk>inspect', '</thin', 'k>answer']) {
    events.push({ type: 'chunk', data: { iteration: 1, chunk: { content } } });
  }
  var restored = rs.restoreChildSession('parent', 'sid', events);
  at.equal(restored.trace.steps[0].llmCall.thinking, 'inspect');
  at.equal(restored.trace.steps[0].llmCall.content, 'answer');
  var disk = { status: 'completed', completedAt: 4, steps: [{ stepIndex: 1,
    llmCall: { content: 'answer in full', thinking: 'inspect everything' } }] };
  var full = rs.restoreChildSession('parent', 'sid', events, null, disk);
  at.equal(full.trace.steps[0].llmCall.content, 'answer in full');
  at.equal(full.trace.steps[0].llmCall.thinking, 'inspect everything');
  var final = [{ type: 'child_result', data: { status: 'stopped', loopResult: {
    failure: { message: 'test stop' }, completionEvidence: { verified: false }, report: 'first report'
  } } }];
  at.equal(pe.preferChildEvidence(events, final), false);
  var stopped = rs.restoreChildSession('parent', 'sid', final);
  at.equal(stopped.result.report, 'first report');
  at.equal(stopped.result.completionEvidence.verified, false);
  at.ok(ui.buildSubagentDropdownCardHtml(stopped, true).includes('test stop'));
}

function checkPartialTools() {
  var chunk = { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '{"key":' } }] };
  var row = rs.restoreChildSession('parent', 'sid', [{ type: 'chunk', data: { iteration: 1, chunk } }]);
  var call = row.trace.steps[0].toolCalls[0];
  at.equal(call.incomplete, true);
  at.equal(call.arguments, '{"key":');
  at.equal(call.toolName, 'lookup');
  at.equal(call.success, false);
  for (var value of [0, false]) {
    var html = ui.buildSubagentToolCardHtml({ id: 'tool', output: value });
    at.ok(html.includes('cr-tool-card-result-pre">' + value + '</pre>'));
  }
}

ts.test('restore split reasoning, retain complete traces and result metadata', checkReplay);
ts.test('preserve unfinished calls and falsy tool outputs', checkPartialTools);
