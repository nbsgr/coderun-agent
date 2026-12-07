// checkpointRestoreService.js
// Restores individual files or checkpoint snapshots and syncs subagent diff status.
// Pure functions, traditional function declarations only.

import * as vscode from 'vscode';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as cm from '../../tools/checkpointManager.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';

// ==========================================
// CHECKPOINT UNDO & RESTORE
// ==========================================

export async function undoFile(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = wc.getWorkspaceFolder();
    var undoSessionId = message.sessionId || message.conversationId;
    var targetPath = message.path || message.filePath || '';
    var result = targetPath
      ? await cm.undoFile(targetPath, wsPath, undoSessionId)
      : await cm.undoLast(wsPath, undoSessionId);
    var statusMsg = (result && result.message) || 'Nothing to undo';
    vscode.window.showInformationMessage(statusMsg);
    wr.postWebviewMessage(webview, { type: 'undoComplete', message: statusMsg }, '[CHECKPOINTS]');
  } catch (err) {
    wr.postWebviewMessage(webview, { type: 'undoComplete', message: err ? err.message : 'Undo failed' }, '[CHECKPOINTS]');
  }
}

export async function undoCheckpoint(message, webview) {
  if (!message || typeof message !== 'object') return;
  try {
    var wsPath = wc.getWorkspaceFolder();
    var undoSessionId = message.sessionId || message.conversationId;
    var targetPath = message.filePath || message.path || '';
    var result = null;
    if (message.checkpointId) {
      result = await cm.undoCheckpointById(message.checkpointId, wsPath, undoSessionId);
    } else if (targetPath) {
      result = await cm.undoFile(targetPath, wsPath, undoSessionId);
    }
    wr.postWebviewMessage(webview, {
      type: 'undoCheckpointResult',
      filePath: (result && result.filePath) || targetPath,
      checkpointId: message.checkpointId,
      success: result ? result.success : false,
      message: result ? result.message : 'Failed'
    }, '[CHECKPOINTS]');
    if (result && result.success) {
      if (sb && typeof sb.markSubagentDiffUndone === 'function') {
        sb.markSubagentDiffUndone(targetPath || (result && result.filePath), message.checkpointId);
      }
      vscode.window.showInformationMessage(result.message);
    }
  } catch (err) {
    wr.postWebviewMessage(webview, {
      type: 'undoCheckpointResult',
      filePath: message.filePath || message.path || '',
      checkpointId: message.checkpointId,
      success: false,
      message: err ? err.message : 'Undo failed'
    }, '[CHECKPOINTS]');
  }
}
