// diffshandler.js (extension side)
// Handles interactive diff reviews, patch application, and checkpoint undo actions
// Strict traditional function declarations only

import * as vscode from 'vscode';
import { getWorkspaceFolder } from '../context/workspaceContext.js';
import * as diffManager from '../tools/diffManager.js';
import * as checkpointManager from '../tools/checkpointManager.js';
import * as subagentManager from '../agents/subagentManager.js';

function safePostMsg(webview, payload) {
  if (webview && typeof webview.postMessage === 'function') {
    try {
      webview.postMessage(payload);
    } catch (e) {
      console.debug('[DIFFS HANDLER] PostMessage failed:', e ? e.message : e);
    }
  }
}

export async function handleAcceptDiff(message, webview) {
  if (!message || typeof message !== 'object' || !message.diffId) return;
  try {
    var wsPath = getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    var result = await diffManager.applyPatch(message.diffId, wsPath, diffSessionId);
    if (subagentManager && typeof subagentManager.updateSubagentDiffStatus === 'function') {
      if (result && result.success) {
        subagentManager.updateSubagentDiffStatus(message.diffId, 'approved');
      } else {
        subagentManager.updateSubagentDiffStatus(message.diffId, 'rejected');
      }
    }
    safePostMsg(webview, { type: 'diffResult', diffId: message.diffId, sessionId: diffSessionId, result: result });
  } catch (err) {
    safePostMsg(webview, { type: 'diffResult', diffId: message.diffId, sessionId: message.sessionId || message.conversationId, result: { success: false, message: err ? err.message : String(err) } });
  }
}

export async function handleAcceptAllDiffs(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    var results = await diffManager.acceptAll(wsPath, diffSessionId);
    if (subagentManager && typeof subagentManager.updateSubagentDiffStatus === 'function' && Array.isArray(results)) {
      for (var rIdx = 0; rIdx < results.length; rIdx++) {
        if (results[rIdx] && results[rIdx].diffId) {
          subagentManager.updateSubagentDiffStatus(results[rIdx].diffId, results[rIdx].success ? 'approved' : 'rejected');
        }
      }
    }
    safePostMsg(webview, { type: 'diffAllResult', sessionId: diffSessionId, results: results });
  } catch (err) {
    safePostMsg(webview, { type: 'diffAllResult', sessionId: message.sessionId || message.conversationId, results: [], error: err ? err.message : String(err) });
  }
}

export function handleRejectDiff(message, webview) {
  if (!message || typeof message !== 'object' || !message.diffId) return;
  var diffSessionId = message.sessionId || message.conversationId;
  var result = diffManager.rejectPatch(message.diffId, diffSessionId);
  if (subagentManager && typeof subagentManager.updateSubagentDiffStatus === 'function') {
    subagentManager.updateSubagentDiffStatus(message.diffId, 'rejected');
  }
  safePostMsg(webview, { type: 'diffResult', diffId: message.diffId, sessionId: diffSessionId, result: result });
}

export function handleRejectAllDiffs(message, webview) {
  if (!message || typeof message !== 'object') return;
  var diffSessionId = message.sessionId || message.conversationId;
  var results = diffManager.rejectAll(diffSessionId);
  if (subagentManager && typeof subagentManager.updateSubagentDiffStatus === 'function' && Array.isArray(results)) {
    for (var rIdx2 = 0; rIdx2 < results.length; rIdx2++) {
      if (results[rIdx2] && results[rIdx2].diffId) {
        subagentManager.updateSubagentDiffStatus(results[rIdx2].diffId, 'rejected');
      }
    }
  }
  safePostMsg(webview, { type: 'diffAllResult', sessionId: diffSessionId, results: results });
}

export function handleOpenDiffEditor(message) {
  if (message && typeof message === 'object' && message.diffId) {
    var wsPath = getWorkspaceFolder();
    var diffSessionId = message.sessionId || message.conversationId;
    Promise.resolve(diffManager.openDiffEditor(message.diffId, wsPath, diffSessionId)).catch(function onOpenDiffErr(err) {
      console.warn('[DIFFS HANDLER] Failed to open diff editor:', err ? err.message : err);
    });
  }
}

export async function handleUndoFile(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = getWorkspaceFolder();
    var undoSessionId = message.sessionId || message.conversationId;
    var targetPath = message.path || message.filePath || '';
    var result;
    if (targetPath) {
      result = await checkpointManager.undoFile(targetPath, wsPath, undoSessionId);
    } else {
      result = await checkpointManager.undoLast(wsPath, undoSessionId);
    }
    if (result && result.success) {
      vscode.window.showInformationMessage(result.message);
      safePostMsg(webview, { type: 'undoComplete', message: result.message });
    } else {
      var errMsg = (result && result.message) || 'Nothing to undo';
      vscode.window.showInformationMessage(errMsg);
      safePostMsg(webview, { type: 'undoComplete', message: errMsg });
    }
  } catch (err) {
    safePostMsg(webview, { type: 'undoComplete', message: err ? err.message : 'Undo failed' });
  }
}

export async function handleUndoCheckpoint(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = getWorkspaceFolder();
    var undoSessionId = message.sessionId || message.conversationId;
    var targetPath = message.filePath || message.path || '';
    var result = null;
    if (message.checkpointId) {
      result = await checkpointManager.undoCheckpointById(message.checkpointId, wsPath, undoSessionId);
    } else if (targetPath) {
      result = await checkpointManager.undoFile(targetPath, wsPath, undoSessionId);
    }
    safePostMsg(webview, {
      type: 'undoCheckpointResult',
      filePath: (result && result.filePath) || targetPath,
      checkpointId: message.checkpointId,
      success: result ? result.success : false,
      message: result ? result.message : 'Failed'
    });
    if (result && result.success) {
      if (subagentManager && typeof subagentManager.markSubagentDiffUndone === 'function') {
        subagentManager.markSubagentDiffUndone(targetPath || (result && result.filePath), message.checkpointId);
      }
      vscode.window.showInformationMessage(result.message);
    }
  } catch (err) {
    safePostMsg(webview, {
      type: 'undoCheckpointResult',
      filePath: message.filePath || message.path || '',
      checkpointId: message.checkpointId,
      success: false,
      message: err ? err.message : 'Undo failed'
    });
  }
}
