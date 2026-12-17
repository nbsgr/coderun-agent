// ==========================================
// MANAGE CHILD DASHBOARD REQUESTS AND RETRIES
// ==========================================
import * as ds from '../dashboard/dashboardState.js';
import * as sv from './dashboardSubagentsView.js';
import * as tz from '../traces/subagentTracesView.js';
import * as cc from './mergeChildCache.js';

var routes = {
  getSubagents: { loading: 'loadingSubagents', reply: 'loadedSubagents' },
  getSubagentTraces: { loading: 'loadingSubagentTraces', reply: 'loadedSubagentTraces' }
};
var outstanding = new Map();
var sequence = 0;

// Coalesce requests per chat and tab. A lost reply cannot permanently prevent a refresh.
export function requestChildren(sessionId, type) {
  var route = routes[type];
  if (!sessionId || !route || !ds.state.isVsCode || !globalThis.window?.VSCODE_API) return;
  var key = route.reply + ':' + sessionId;
  if (outstanding.has(key)) return;
  var requestId = ++sequence;
  function expireRequest() {
    receiveChildren({ sessionId, requestId, type: route.reply, error: 'Loading timed out. Reopen this tab to retry.' });
  }
  var timer = setTimeout(expireRequest, 30000);
  timer.unref?.();
  outstanding.set(key, { requestId, timer });
  ds.state[route.loading][sessionId] = true;
  try {
    window.VSCODE_API.postMessage({ type, sessionId, requestId });
  } catch (error) {
    console.error('[DASHBOARD] Request failed', error.message);
    receiveChildren({ sessionId, requestId, type: route.reply, error: 'Request failed. Reopen this tab to retry.' });
  }
}

// Accept legacy unnumbered replies, but ignore superseded or duplicate numbered replies.
export function receiveChildren(message) {
  var id = message.sessionId;
  if (!id) return;
  var key = message.type + ':' + id;
  var pending = outstanding.get(key);
  if (message.requestId != null && message.requestId !== pending?.requestId) return;
  clearTimeout(pending?.timer);
  outstanding.delete(key);
  var isList = message.type === 'loadedSubagents';
  delete ds.state[isList ? 'loadingSubagents' : 'loadingSubagentTraces'][id];
  var failure = message.error;
  if (!failure) {
    try {
      cc.mergeChildCache(id, isList, isList ? message.subagents : message.traces, message.snapshot === true);
    } catch (error) {
      console.error('[DASHBOARD] Child cache merge failed', error.message);
      failure = 'Unable to refresh history. Reopen this tab to retry.';
    }
  }
  if (ds.state.activeConversationId !== id || typeof document === 'undefined') return;
  refreshPanel('subagents-area-container', sv.renderSubagentsView, isList && failure);
  refreshPanel('subagent-traces-area-container', tz.renderSubagentTracesView, !isList && failure);
}

function refreshPanel(id, render, failure) {
  var panel = document.getElementById(id);
  if (!panel || panel.style.display === 'none') return;
  if (failure) panel.textContent = failure;
  else render(panel);
}
