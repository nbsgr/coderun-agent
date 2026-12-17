// ==========================================
// CHECK CHILD LOAD, RETRY AND CACHE ORDER
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as cv from '../../src/UI/manager/dashboard/conversationStore.js';
import * as hc from '../../src/UI/controller/dashboard/dashboardHostController.js';
import * as sh from '../../src/UI/manager/subagents/subagentSessionHelpers.js';

function checkRequests() {
  var messages = [];
  var prior = globalThis.window;
  var isVsCode = ds.state.isVsCode;
  function postMessage(request) {
    messages.push(request);
  }
  try {
    globalThis.window = { VSCODE_API: { postMessage } };
    ds.state.isVsCode = true;
    cv.prefetchSubagentsAndTraces('probe');
    cv.prefetchSubagentsAndTraces('probe');
    at.equal(messages.length, 2);
    for (var request of messages) reply(request, [], 'read failed');
    at.ok(!ds.state.loadingSubagents.probe && !ds.state.loadingSubagentTraces.probe);
    cv.prefetchSubagentsAndTraces('probe');
    at.equal(messages.length, 4);
    for (var early of messages.slice(0, 2)) reply(early, []);
    at.ok(ds.state.loadingSubagents.probe && ds.state.loadingSubagentTraces.probe);
    for (var empty of messages.slice(2)) reply(empty, []);
    at.ok(!ds.state.loadingSubagents.probe && !ds.state.loadingSubagentTraces.probe);
    var good = { id: 'trace', sessionId: 'child', completedAt: 4, status: 'completed', steps: [{ llmCall: { content: 'answer' } }] };
    var old = { ...good, completedAt: 7, status: 'interrupted', steps: [] };
    for (var trace of [good, old]) {
      cv.prefetchSubagentsAndTraces('probe');
      for (var latest of messages.slice(-2)) reply(latest, [trace]);
    }
    for (var key of ['coderun_subagents_probe', 'coderun_subagent_traces_probe']) {
      var row = JSON.parse(sh.readDashboardSubagentStorage(key))[0];
      at.equal(row.status, 'completed');
      at.equal((row.trace || row).steps[0].llmCall.content, 'answer');
    }
  } finally {
    globalThis.window = prior;
    ds.state.isVsCode = isVsCode;
  }
}

function reply(request, traces, error) {
  var subagents = [];
  for (var trace of traces) subagents.push({ sessionId: trace.sessionId, status: trace.status, trace });
  var type = request.type === 'getSubagents' ? 'loadedSubagents' : 'loadedSubagentTraces';
  hc.handleWindowMessage({ data: { ...request, type, traces, subagents, error } });
}
ts.test('child requests settle on empty and failed replies and reject stale snapshots', checkRequests);
