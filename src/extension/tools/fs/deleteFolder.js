// ==========================================
// DELETE FOLDER TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as cm from '../checkpointManager.js';
import * as fl from '../fileLockManager.js';
import * as th from '../shared/toolHelpers.js';

async function safeRmDir(target) {
  try {
    await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch (err) {
    if (existsSync(target)) throw err;
  }
}

// Recursively delete a folder after snapshotting its subtree for undo
export async function* deleteFolderTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var agentId = (context && context.agentId) || undefined;
  var folderPath = (args && args.folder_path) || '';
  yield { type: 'action', action: 'delete_folder', message: 'Deleting folder: ' + folderPath };
  try {
    var target = th.resolveToolPath(workspace, folderPath);
    var cpId = null;

    async function performLockedDeleteFolder() {
      if (!existsSync(target)) {
        return { success: true, checkpointId: null, alreadyMissing: true };
      }
      try {
        cpId = await cm.createFolderDeleteCheckpoint(folderPath, workspace, sessionId, 'Deleted: ' + folderPath, agentId);
      } catch (cpErr) {
        console.error('[TOOLS:RMDIR] Folder checkpoint creation failed:', cpErr.message);
        return { success: false, message: 'Checkpoint creation failed for ' + folderPath + '; folder deletion aborted for safety.' };
      }
      if (!cpId) {
        return { success: false, message: 'Checkpoint creation failed for ' + folderPath + '; folder deletion aborted for safety.' };
      }
      await safeRmDir(target);
      return { success: true, checkpointId: cpId };
    }

    var dfResult = await fl.withFileLock(target, performLockedDeleteFolder);
    if (!dfResult || !dfResult.success) {
      var dfErrMsg = dfResult && dfResult.message ? dfResult.message : 'Folder delete failed under file lock.';
      yield { type: 'tool_result', tool: 'delete_folder', success: false, folder_path: folderPath, message: dfErrMsg };
      return;
    }
    yield {
      type: 'tool_result',
      tool: 'delete_folder',
      success: true,
      folder_path: folderPath,
      message: 'Folder deleted: ' + folderPath,
      checkpoint_id: dfResult ? dfResult.checkpointId : null,
      is_directory: true
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'delete_folder', success: false, message: err.message };
  }
}
