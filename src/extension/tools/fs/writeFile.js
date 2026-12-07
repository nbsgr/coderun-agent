// ==========================================
// WRITE FILE TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as lw from '../shared/lockedFileWrite.js';

// Create or overwrite a file with diff review, optimistic lock, and checkpoint safety
export async function* writeFileTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var filePath = (args && args.file_path) || '';
  var content = (args && args.content) || '';
  yield { type: 'action', action: 'write_file', message: 'Writing file: ' + filePath };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    var existed = existsSync(target);
    var originalContent = existed ? await fs.readFile(target, 'utf-8') : '';
    var originalHash = th.computeSha256(originalContent);

    // Pause for interactive diff approval before mutating disk
    var deferred = th.createDeferredPromise();
    var diffId = 'diff_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    yield {
      type: 'request_diff',
      id: diffId,
      tool: 'write_file',
      file_path: filePath,
      original_content: originalContent,
      new_content: content,
      is_new_file: !existed,
      deferred: deferred,
      sessionId: sessionId
    };

    var diffResult = await deferred.promise;
    if (!diffResult || !diffResult.accepted) {
      var rejectMsg = diffResult && diffResult.message ? diffResult.message : 'Write rejected by user.';
      yield { type: 'tool_result', tool: 'write_file', success: false, file_path: filePath, message: rejectMsg, rejected: true };
      return;
    }

    var writeResult = await lw.commitLockedFileWrite({
      target: target,
      filePath: filePath,
      workspace: workspace,
      sessionId: sessionId,
      agentId: context && context.agentId,
      originalHash: originalHash,
      newContent: content,
      allowCreate: true,
      existed: existed,
      checkpointLabel: (existed ? 'Edited: ' : 'Created: ') + filePath
    });

    if (!writeResult || !writeResult.success) {
      var writeErrMsg = writeResult && writeResult.message ? writeResult.message : 'Write failed under file lock.';
      yield { type: 'tool_result', tool: 'write_file', success: false, file_path: filePath, message: writeErrMsg, conflict: writeResult && writeResult.conflict };
      return;
    }

    yield { type: 'tool_result', tool: 'write_file', success: true, file_path: filePath, message: 'File written: ' + filePath, checkpoint_id: writeResult.checkpointId };
  } catch (err) {
    yield { type: 'tool_result', tool: 'write_file', success: false, message: err.message };
  }
}
