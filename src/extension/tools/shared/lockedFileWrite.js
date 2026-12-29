// ==========================================
// LOCKED FILE WRITE AND CHECKPOINT COMMIT
// ==========================================

import * as modes from '../permissionModes.js';
import * as vt from './verifyCanonicalTarget.js';
import { existsSync } from 'fs';
import * as pv from './publishVerifiedFile.js';
import * as cm from '../checkpointManager.js';
import * as fl from '../fileLockManager.js';
import * as pk from '../../context/knowledge/projectKnowledge.js';
import * as th from './toolHelpers.js';

// Commit an approved file write/edit/patch under per-file lock with optimistic hash & checkpoint safety
export async function commitLockedFileWrite(opts) {
  var target = opts.target;
  var filePath = opts.filePath;
  var workspace = opts.workspace;
  var sessionId = opts.sessionId;
  var agentId = opts.agentId;
  var originalHash = opts.originalHash;
  var newContent = opts.newContent;
  var allowCreate = Boolean(opts.allowCreate);
  var existed = Boolean(opts.existed);
  var checkpointLabel = opts.checkpointLabel;

  async function performLockedCommit() {
    var currentDiskContent = '';
    var currentExisted = existsSync(target);
    var expected = currentExisted ? vt.verifyCanonicalTarget(target) : null;
    if (currentExisted && !existed) return { success: false, conflict: true, message: 'File created during approval' };
    if (currentExisted) {
      try {
        var limit = allowCreate ? th.MAX_REPLACE_BYTES : th.MAX_MUTABLE_TEXT_BYTES;
        currentDiskContent = await th.readBoundedUtf8File(target, limit, 'lockedFileWrite');
      } catch (readErr) {
        return { success: false, message: 'Failed to read file under lock: ' + readErr.message };
      }
    } else if (!allowCreate || existed) {
      return {
        success: false,
        conflict: true,
        message: 'Conflict: ' + filePath + ' was deleted on disk before ' + (allowCreate ? 'write.' : 'edit.')
      };
    }

    var currentHash = th.computeSha256(currentDiskContent);
    if (currentHash !== originalHash) {
      return {
        success: false,
        conflict: true,
        message: 'Conflict: ' + filePath + ' has changed on disk since this diff was created. Please review the newest file content.'
      };
    }

    var cpId = null;
    try {
      cpId = await cm.createCheckpoint(filePath, workspace, sessionId, checkpointLabel, agentId, newContent);
    } catch (cpErr) {
      return { success: false, message: 'Checkpoint creation error: ' + cpErr.message };
    }

    if ((!allowCreate || existed) && !cpId) {
      return {
        success: false,
        message: 'Checkpoint creation failed for ' + filePath + '; operation aborted for safety.'
      };
    }

    if (th.resolveToolPath(workspace, filePath) !== target) throw new Error('Target changed during approval');
    if (modes.getPermissionMode(sessionId) === 'readOnly') return { success: false, message: 'Chat is now read only.' };
    await pv.publishVerifiedFile(target, newContent, expected);

    try {
      await pk.touchFile(filePath);
    } catch (touchErr) {
      console.debug('[TOOLS] Non-fatal projectKnowledge touch fallback:', touchErr ? touchErr.message : touchErr);
    }

    return { success: true, checkpointId: cpId };
  }

  return await fl.withFileLock(target, performLockedCommit);
}
