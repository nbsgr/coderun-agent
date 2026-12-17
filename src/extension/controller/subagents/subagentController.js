// subagentController.js
// Pure controller routing subagent query, pause, resume, and stop IPC requests.
// Pure functions, traditional function declarations only.

import * as sc from '../../manager/subagents/subagentControlService.js';
import * as wr from '../ipc/webviewResponder.js';

// ==========================================
// SUBAGENTS LIFECYCLE CONTROLLER
// ==========================================

export async function handleGetSubagents(message, webview, extensionContext) {
  if (!message || typeof message !== 'object' || !message.sessionId) return;
  try {
    var subs = await sc.listSubagentsWithTraces(message.sessionId, extensionContext);
    wr.postWebviewMessage(webview, {
      type: 'loadedSubagents', requestId: message.requestId,
      sessionId: message.sessionId,
      snapshot: true, subagents: subs
    }, '[SUBAGENTS]');
  } catch (e) {
    console.error('[SUBAGENTS] Failed to list subagents:', e ? e.message : e);
    wr.postWebviewMessage(webview, {
      type: 'loadedSubagents', sessionId: message.sessionId, requestId: message.requestId,
      subagents: [], error: 'Unable to load saved subagents. Reopen this tab to retry.'
    }, '[SUBAGENTS]');
  }
}

export async function handlePauseSubagent(message) {
  if (message && message.agentId) {
    try {
      await sc.pauseSubagentById(message.agentId, message.sessionId || message.conversationId);
    } catch (e) {
      console.error('[SUBAGENTS] Failed to pause subagent:', e ? e.message : e);
    }
  }
}

export async function handleResumeSubagent(message) {
  if (message && message.agentId) {
    try {
      await sc.resumeSubagentById(message.agentId, message.sessionId || message.conversationId);
    } catch (e) {
      console.error('[SUBAGENTS] Failed to resume subagent:', e ? e.message : e);
    }
  }
}

export async function handleStopSubagent(message) {
  if (message && message.agentId) {
    try {
      await sc.stopSubagentById(message.agentId, message.sessionId || message.conversationId, message.reason);
    } catch (e) {
      console.error('[SUBAGENTS] Failed to stop subagent:', e ? e.message : e);
    }
  }
}
