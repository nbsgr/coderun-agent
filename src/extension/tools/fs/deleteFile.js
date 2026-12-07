// ==========================================
// DELETE FILE TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as cm from '../checkpointManager.js';
import * as fl from '../fileLockManager.js';
import * as th from '../shared/toolHelpers.js';

async function safeUnlink(target) {
  try {
    try {
      await fs.chmod(target, 0o666);
    } catch (chmodErr) {
      console.debug('[TOOLS:DELETE] chmod skipped:', chmodErr ? chmodErr.message : chmodErr);
    }
    await fs.unlink(target);
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      await th.sleep(150);
      await fs.rm(target, { force: true, maxRetries: 3, retryDelay: 100 });
    } else if (existsSync(target)) {
      throw err;
    }
  }
}

// Permanently delete a file after capturing a rollback checkpoint under lock
export async function* deleteFileTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var filePath = (args && args.file_path) || '';
  yield { type: 'action', action: 'delete_file', message: 'Deleting file: ' + filePath };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'delete_file', success: false, message: 'File not found: ' + filePath };
      return;
    }

    async function performLockedDelete() {
      if (!existsSync(target)) {
        return { success: false, message: 'File already deleted or missing: ' + filePath };
      }
      var cpId = null;
      try {
        cpId = await cm.createCheckpoint(filePath, workspace, sessionId, 'Deleted: ' + filePath, context && context.agentId);
      } catch (cpErr) {
        return { success: false, message: 'Checkpoint creation error: ' + cpErr.message };
      }
      if (!cpId) {
        return { success: false, message: 'Checkpoint creation failed for ' + filePath + '; deletion aborted for safety.' };
      }
      await safeUnlink(target);
      return { success: true, checkpointId: cpId };
    }

    var delResult = await fl.withFileLock(target, performLockedDelete);
    if (!delResult || !delResult.success) {
      var delErrMsg = delResult && delResult.message ? delResult.message : 'Delete failed under file lock.';
      yield { type: 'tool_result', tool: 'delete_file', success: false, file_path: filePath, message: delErrMsg };
      return;
    }

    yield { type: 'tool_result', tool: 'delete_file', success: true, file_path: filePath, message: 'File deleted: ' + filePath, checkpoint_id: delResult.checkpointId };
  } catch (err) {
    yield { type: 'tool_result', tool: 'delete_file', success: false, message: err.message };
  }
}
