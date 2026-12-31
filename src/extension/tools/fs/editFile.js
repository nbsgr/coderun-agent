// ==========================================
// EDIT FILE TOOL
// ==========================================

import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as fm from '../shared/fuzzyMatch.js';
import * as lw from '../shared/lockedFileWrite.js';
import * as dr from '../shared/diffRequestHelper.js';

// Replace a unique occurrence in a file using 3-tier matching, diff approval, and checkpointing
export async function* editFileTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var filePath = (args && args.file_path) || '';
  var oldString = (args && args.old_string) || '';
  var newString = (args && args.new_string) || '';
  yield { type: 'action', action: 'edit_file', message: 'Editing file: ' + filePath };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'edit_file', success: false, message: 'File not found: ' + filePath };
      return;
    }
    var content = await th.readBoundedUtf8File(target, th.MAX_MUTABLE_TEXT_BYTES, 'edit_file');
    var originalHash = th.computeSha256(content);
    var replaced = fm.replaceUniqueBlock(content, oldString, newString, content.indexOf('\r\n') !== -1);
    if (!replaced.ok) {
      var errMsg = replaced.reason === 'empty'
        ? 'old_string is empty.'
        : (replaced.reason === 'ambiguous'
          ? 'Multiple fuzzy matches for old_string found in file. Please provide more surrounding context.'
          : 'old_string not found in file (tried exact, fuzzy line, and whitespace matching).');
      yield { type: 'tool_result', tool: 'edit_file', success: false, message: errMsg };
      return;
    }

    var diffOutcome = yield* dr.requestAndAwaitDiffApproval({
      tool: 'edit_file',
      filePath: filePath,
      originalContent: content,
      newContent: replaced.content,
      isNewFile: false,
      sessionId: sessionId,
      context: context
    });

    if (!diffOutcome || !diffOutcome.accepted) {
      var editRejectMsg = diffOutcome && diffOutcome.message ? diffOutcome.message : 'Edit rejected by user.';
      yield {
        type: 'tool_result',
        tool: 'edit_file',
        success: false,
        file_path: filePath,
        message: editRejectMsg,
        rejected: true,
        diffSnapshot: diffOutcome ? diffOutcome.diffSnapshot : null
      };
      return;
    }

    var editResult = await lw.commitLockedFileWrite({
      target: target,
      filePath: filePath,
      workspace: workspace,
      sessionId: sessionId,
      agentId: context && context.agentId,
      originalHash: originalHash,
      newContent: diffOutcome.approvedContent ?? replaced.content,
      allowCreate: false,
      existed: true,
      checkpointLabel: 'Edited: ' + filePath
    });

    if (!editResult || !editResult.success) {
      var editErrMsg = editResult && editResult.message ? editResult.message : 'Edit failed under file lock.';
      yield {
        type: 'tool_result',
        tool: 'edit_file',
        success: false,
        file_path: filePath,
        message: editErrMsg,
        conflict: editResult && editResult.conflict,
        diffSnapshot: diffOutcome.diffSnapshot
      };
      return;
    }

    yield {
      type: 'tool_result',
      tool: 'edit_file',
      success: true,
      file_path: filePath,
      message: 'File edited: ' + filePath + (diffOutcome.partial ? ' (partial approval, respect rejected edits and recheck diagnostics)' : ''),
      partial: diffOutcome.partial,
      checkpoint_id: editResult.checkpointId,
      diffSnapshot: diffOutcome.diffSnapshot
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'edit_file', success: false, message: err.message };
  }
}
