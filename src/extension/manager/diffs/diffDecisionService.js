// diffDecisionService.js
// Coordinates patch approval/rejection and VS Code diff editor preview actions.
// Pure functions, traditional function declarations only.

import * as sections from './sections.js';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as dm from '../../tools/diffManager.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// DIFF REVIEW & PATCH DECISIONS
// ==========================================

export async function acceptDiff(message, webview) {
  if (!message || typeof message !== 'object' || !message.diffId) return;
  try {
    var wsPath = wc.getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    var selected;
    if (message.sections) {
      var patch = dm.getPatch(message.diffId, diffSessionId);
      if (!diffSessionId || !patch) return;
      selected = await sections.choose(patch);
      if (selected === undefined || dm.getPatch(message.diffId, diffSessionId) !== patch) return;
    }
    var result = await dm.applyPatch(message.diffId, wsPath, diffSessionId, selected);
    if (sb && typeof sb.updateSubagentDiffStatus === 'function') {
      sb.updateSubagentDiffStatus(message.diffId, result && result.success ? 'approved' : 'rejected');
    }
    wr.postWebviewMessage(webview, { type: 'diffResult', diffId: message.diffId, sessionId: diffSessionId, result: result }, '[DIFFS]');
  } catch (err) {
    wr.postWebviewMessage(webview, { type: 'diffResult', diffId: message.diffId, sessionId: message.sessionId || message.conversationId, result: { success: false, message: err ? err.message : String(err) } }, '[DIFFS]');
  }
}

export async function acceptAllDiffs(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = wc.getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    var results = await dm.acceptAll(wsPath, diffSessionId);
    if (sb && typeof sb.updateSubagentDiffStatus === 'function' && Array.isArray(results)) {
      for (var rIdx = 0; rIdx < results.length; rIdx++) {
        if (results[rIdx] && results[rIdx].diffId) {
          sb.updateSubagentDiffStatus(results[rIdx].diffId, results[rIdx].success ? 'approved' : 'rejected');
        }
      }
    }
    wr.postWebviewMessage(webview, { type: 'diffAllResult', sessionId: diffSessionId, results: results }, '[DIFFS]');
  } catch (err) {
    wr.postWebviewMessage(webview, { type: 'diffAllResult', sessionId: message.sessionId || message.conversationId, results: [], error: err ? err.message : String(err) }, '[DIFFS]');
  }
}

export function rejectDiff(message, webview) {
  if (!message || typeof message !== 'object' || !message.diffId) return;
  var diffSessionId = message.sessionId || message.conversationId;
  var result = dm.rejectPatch(message.diffId, diffSessionId);
  if (sb && typeof sb.updateSubagentDiffStatus === 'function') {
    sb.updateSubagentDiffStatus(message.diffId, 'rejected');
  }
  wr.postWebviewMessage(webview, { type: 'diffResult', diffId: message.diffId, sessionId: diffSessionId, result: result }, '[DIFFS]');
}

export function rejectAllDiffs(message, webview) {
  if (!message || typeof message !== 'object') return;
  var diffSessionId = message.sessionId || message.conversationId;
  var results = dm.rejectAll(diffSessionId);
  if (sb && typeof sb.updateSubagentDiffStatus === 'function' && Array.isArray(results)) {
    for (var rIdx = 0; rIdx < results.length; rIdx++) {
      if (results[rIdx] && results[rIdx].diffId) {
        sb.updateSubagentDiffStatus(results[rIdx].diffId, 'rejected');
      }
    }
  }
  wr.postWebviewMessage(webview, { type: 'diffAllResult', sessionId: diffSessionId, results: results }, '[DIFFS]');
}

export function openDiffEditor(message) {
  if (message && typeof message === 'object' && message.diffId) {
    var wsPath = wc.getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    Promise.resolve(dm.openDiffEditor(message.diffId, wsPath, diffSessionId)).catch(function onOpenDiffErr(err) {
      console.warn('[DIFFS] Failed to open diff editor:', err ? err.message : err);
    });
  }
}
