// ==========================================
// CREATE FOLDER TOOL
// ==========================================

import * as vt from '../shared/verifyCanonicalTarget.js';
import { existsSync } from 'fs';
import * as cm from '../checkpointManager.js';
import * as fl from '../fileLockManager.js';
import * as th from '../shared/toolHelpers.js';

// Create a workspace directory and record an undo checkpoint if newly created
export async function* createFolderTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var agentId = (context && context.agentId) || undefined;
  var folderPath = (args && args.folder_path) || '';
  yield { type: 'action', action: 'create_folder', message: 'Creating folder: ' + folderPath };
  try {
    var target = th.resolveToolPath(workspace, folderPath);
    var existed = false;
    var cpId = null;

    async function performLockedCreateFolder() {
      existed = existsSync(target);
      if (!existed) {
        try {
          cpId = await cm.createFolderCheckpoint(folderPath, workspace, sessionId, 'Created: ' + folderPath, false, agentId);
        } catch (cpErr) {
          console.debug('[TOOLS:MKDIR] Non-fatal checkpoint fallback:', cpErr ? cpErr.message : cpErr);
        }
      }
      vt.ensureCanonicalDirectory(target);
      return { success: true, checkpointId: cpId, existed: existed };
    }

    var cfResult = await fl.withFileLock(target, performLockedCreateFolder);
    yield {
      type: 'tool_result',
      tool: 'create_folder',
      success: true,
      folder_path: folderPath,
      message: 'Folder created: ' + folderPath,
      checkpoint_id: cfResult ? cfResult.checkpointId : null,
      is_directory: true,
      existed: cfResult ? cfResult.existed : existed
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'create_folder', success: false, message: err.message };
  }
}
