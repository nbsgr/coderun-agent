// ==========================================
// DELETE FOLDER TOOL
// ==========================================

import * as ps from '../pathSecurity.js';
import * as vt from '../shared/verifyCanonicalTarget.js';
import * as rt from '../shared/removeVerifiedTarget.js';
import { existsSync } from 'fs';
import * as cm from '../checkpointManager.js';
import * as fl from '../fileLockManager.js';
import * as th from '../shared/toolHelpers.js';

// Recursively delete a folder after snapshotting its subtree for undo
export async function* deleteFolderTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var agentId = (context && context.agentId) || undefined;
  var folderPath = (args && args.folder_path) || '';
  yield { type: 'action', action: 'delete_folder', message: 'Deleting folder: ' + folderPath };
  try {
    var target = th.resolveToolPath(workspace, folderPath);
    if (target === ps.getCanonicalWorkspace(workspace) || target === ps.getCanonicalSandboxRoot()) {
      throw new Error('Cannot delete a workspace or sandbox root');
    }
    var identities = new Map();
    var cpId = null;

    async function performLockedDeleteFolder() {
      if (!existsSync(target)) {
        return { success: true, checkpointId: null, alreadyMissing: true };
      }
      var expected = vt.verifyCanonicalTarget(target);
      try {
        cpId = await cm.createFolderDeleteCheckpoint(folderPath, workspace, sessionId, 'Deleted: ' + folderPath, agentId, identities);
      } catch (cpErr) {
        console.error('[TOOLS:RMDIR] Folder checkpoint creation failed:', cpErr.message);
        return { success: false, message: 'Checkpoint creation failed for ' + folderPath + '; folder deletion aborted for safety.' };
      }
      if (!cpId) {
        return { success: false, message: 'Checkpoint creation failed for ' + folderPath + '; folder deletion aborted for safety.' };
      }
      if (th.resolveToolPath(workspace, folderPath) !== target) throw new Error('Delete target changed');
      await rt.removeVerifiedTarget(target, expected, true, identities);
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
