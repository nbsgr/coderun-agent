// ==========================================
// WRITE FILE TOOL
// ==========================================

import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as lw from '../shared/lockedFileWrite.js';
import * as dr from '../shared/diffRequestHelper.js';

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
    var originalContent = existed ? await th.readBoundedUtf8File(target, th.MAX_REPLACE_BYTES, 'write_file') : '';
    var originalHash = th.computeSha256(originalContent);

    // Pause for unified diff approval before mutating disk
    var diffOutcome = yield* dr.requestAndAwaitDiffApproval({
      tool: 'write_file',
      filePath: filePath,
      originalContent: originalContent,
      newContent: content,
      isNewFile: !existed,
      sessionId: sessionId,
      context: context
    });

    if (!diffOutcome || !diffOutcome.accepted) {
      var rejectMsg = diffOutcome && diffOutcome.message ? diffOutcome.message : 'Write rejected by user.';
      yield {
        type: 'tool_result',
        tool: 'write_file',
        success: false,
        file_path: filePath,
        message: rejectMsg,
        rejected: true,
        diffSnapshot: diffOutcome ? diffOutcome.diffSnapshot : null
      };
      return;
    }

    var writeResult = await lw.commitLockedFileWrite({
      target: target,
      filePath: filePath,
      workspace: workspace,
      sessionId: sessionId,
      agentId: context && context.agentId,
      originalHash: originalHash,
      newContent: diffOutcome.approvedContent ?? content,
      allowCreate: true,
      existed: existed,
      checkpointLabel: (existed ? 'Edited: ' : 'Created: ') + filePath
    });

    if (!writeResult || !writeResult.success) {
      var writeErrMsg = writeResult && writeResult.message ? writeResult.message : 'Write failed under file lock.';
      yield {
        type: 'tool_result',
        tool: 'write_file',
        success: false,
        file_path: filePath,
        message: writeErrMsg,
        conflict: writeResult && writeResult.conflict,
        diffSnapshot: diffOutcome.diffSnapshot
      };
      return;
    }

    yield {
      type: 'tool_result',
      tool: 'write_file',
      success: true,
      file_path: filePath,
      message: 'File written: ' + filePath + (diffOutcome.partial ? ' (partial approval, respect rejected edits and recheck diagnostics)' : ''),
      partial: diffOutcome.partial,
      checkpoint_id: writeResult.checkpointId,
      diffSnapshot: diffOutcome.diffSnapshot
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'write_file', success: false, message: err.message };
  }
}
