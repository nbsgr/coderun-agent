import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as view from '../../src/UI/manager/traces/subagentTracesView.js';

function renderRuns() {
  var previous = globalThis.window;
  var active = ds.state.activeConversationId;
  var records = [];
  function getStorageItem() {
    return JSON.stringify(records);
  }
  function setStorageItem(key, value) {
    records = JSON.parse(value);
  }
  function querySelectorAll(selector) {
    return selector === 'details[open]' ? [{ id: 'subagent_trace_card_first' }] : [];
  }
  globalThis.window = { SubagentPanel: { getStorageItem, setStorageItem } };
  ds.state.activeConversationId = 'parent';
  try {
    var container = { querySelectorAll };
    var child = { name: 'Review <main>', agentId: 'same', sessionId: 'first', status: 'running',
      steps: [{ llmCall: { model: 'model', tokens: { input: 72, output: 9 } } }] };
    view.saveSubagentTraceToLocalStorage('parent', child);
    view.saveSubagentTraceToLocalStorage('parent', { ...child, sessionId: 'second', status: 'interrupted' });
    view.renderSubagentTracesView(container);
    at.equal(records.length, 2);
    at.match(container.innerHTML, /subagent_trace_card_first"[^>]* open>/);
    at.match(container.innerHTML, /subagent_trace_card_second" data-subagent-id="same">/);
    at.match(container.innerHTML, /Review &lt;main&gt;/);
    at.match(container.innerHTML, /1 step · 81 tokens/);
    at.match(container.innerHTML, /INTERRUPTED/);
  } finally {
    ds.state.activeConversationId = active;
    globalThis.window = previous;
  }
}

ts.test('Reused subagent IDs retain independent trace cards and accurate usage', renderRuns);

function delayedSelection() {
  var previous = globalThis.window;
  var active = ds.state.activeConversationId;
  var records = [];
  function getStorageItem() {
    return JSON.stringify(records);
  }
  function setStorageItem(key, value) {
    records = JSON.parse(value);
  }
  function querySelectorAll() {
    return [];
  }
  globalThis.window = { SubagentPanel: { getStorageItem, setStorageItem } };
  ds.state.activeConversationId = 'trace-parent';
  try {
    var container = { querySelectorAll };
    view.renderSubagentTracesView(container, 'late');
    var first = { id: 'reused', sessionId: 'early', agentId: 'agent', status: 'completed' };
    var second = { ...first, sessionId: 'late', status: 'running', steps: [{ stepIndex: 1, llmCall: { content: 'saved reply' } }] };
    view.saveSubagentTraceToLocalStorage('trace-parent', first);
    view.saveSubagentTraceToLocalStorage('trace-parent', second);
    view.saveSubagentTraceToLocalStorage('trace-parent', { ...second, status: 'completed', steps: [] });
    view.renderSubagentTracesView(container);
    at.equal(records.length, 2);
    at.equal(records[1].status, 'completed');
    at.match(container.innerHTML, /saved reply/);
    at.match(container.innerHTML, /subagent_trace_card_late"[^>]* open>/);
    at.doesNotMatch(container.innerHTML, /subagent_trace_card_early"[^>]* open>/);
    view.renderSubagentTracesView(container);
    at.doesNotMatch(container.innerHTML, / open>/);
  } finally {
    ds.state.activeConversationId = active;
    globalThis.window = previous;
  }
}

ts.test('Delayed selection opens one matching session and sparse completion preserves earlier trace steps', delayedSelection);
