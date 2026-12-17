// traceController.js
// Pure controller routing trace save and trace query IPC requests to traceQueryService.
// Pure functions, traditional function declarations only.

import * as tq from '../../manager/traces/traceQueryService.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// EXECUTION TRACES CONTROLLER
// ==========================================

export async function handleSaveTrace(message, extensionContext) {
  if (!message || !message.sessionId) return;
  await tq.saveTraceSnapshot(message.sessionId, extensionContext);
}

export async function handleGetTraces(message, webview, extensionContext) {
  if (!message || typeof message !== 'object' || !message.sessionId) return;
  try {
    var traces = await tq.querySessionTraces(message.sessionId, extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'loadedTraces',
      sessionId: message.sessionId,
      traces: traces
    }, '[TRACES]');
  } catch (e) {
    console.error('[TRACES] Failed to load traces:', e ? e.message : e);
  }
}

export async function handleGetSubagentTraces(message, webview, extensionContext) {
  if (!message || typeof message !== 'object' || !message.sessionId) return;
  try {
    var subTraces = await tq.querySubagentTraces(message.sessionId, extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'loadedSubagentTraces', requestId: message.requestId,
      sessionId: message.sessionId,
      snapshot: true, traces: subTraces
    }, '[TRACES]');
  } catch (e) {
    console.error('[TRACES] Failed to get subagent traces:', e ? e.message : e);
    wr.postWebviewMessage(webview, {
      type: 'loadedSubagentTraces', sessionId: message.sessionId, requestId: message.requestId,
      traces: [], error: 'Unable to load saved subagent traces. Reopen this tab to retry.'
    }, '[SUBAGENTS]');
  }
}
