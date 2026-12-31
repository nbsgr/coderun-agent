// ==========================================
// PATCH FILE TOOL
// ==========================================

import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as fm from '../shared/fuzzyMatch.js';
import * as lw from '../shared/lockedFileWrite.js';
import * as dr from '../shared/diffRequestHelper.js';

// Apply multiple search-and-replace blocks sequentially to a single file
export async function* patchFileTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var sessionId = (context && context.sessionId) || 'default';
  var filePath = (args && args.file_path) || '';
  var patches = (args && args.patches) || [];
  yield { type: 'action', action: 'patch_file', message: 'Patching file: ' + filePath + ' (' + patches.length + ' blocks)' };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'patch_file', success: false, message: 'File not found: ' + filePath };
      return;
    }
    var content = await th.readBoundedUtf8File(target, th.MAX_MUTABLE_TEXT_BYTES, 'patch_file');
    var originalHash = th.computeSha256(content);
    var preserveCrlf = content.indexOf('\r\n') !== -1;
    var newContent = content;

    for (var i = 0; i < patches.length; i++) {
      var p = patches[i];
      var findStr = (p && p.find !== undefined && p.find !== null) ? String(p.find) : '';
      var replaceStr = (p && p.replace !== undefined && p.replace !== null) ? String(p.replace) : '';
      if (!findStr || !findStr.trim()) {
        yield { type: 'tool_result', tool: 'patch_file', success: false, message: 'Patch #' + (i + 1) + ' search block is empty.' };
        return;
      }

      var replaced = fm.replaceUniqueBlock(newContent, findStr, replaceStr, preserveCrlf);
      if (!replaced.ok) {
        var failMsg = replaced.reason === 'empty'
          ? ('Patch #' + (i + 1) + ' search block is empty.')
          : (replaced.reason === 'ambiguous'
            ? ('Patch #' + (i + 1) + ' search block is ambiguous (multiple matches found in file). Please add more context.')
            : ('Patch #' + (i + 1) + ' search block not found in file (tried exact, fuzzy line, and whitespace matching).'));
        yield { type: 'tool_result', tool: 'patch_file', success: false, message: failMsg };
        return;
      }
      newContent = replaced.content;
    }

    var diffOutcome = yield* dr.requestAndAwaitDiffApproval({
      tool: 'patch_file',
      filePath: filePath,
      originalContent: content,
      newContent: newContent,
      isNewFile: false,
      sessionId: sessionId,
      context: context
    });

    if (!diffOutcome || !diffOutcome.accepted) {
      var patchRejectMsg = diffOutcome && diffOutcome.message ? diffOutcome.message : 'Patch rejected by user.';
      yield {
        type: 'tool_result',
        tool: 'patch_file',
        success: false,
        file_path: filePath,
        message: patchRejectMsg,
        rejected: true,
        diffSnapshot: diffOutcome ? diffOutcome.diffSnapshot : null
      };
      return;
    }

    var patchResult = await lw.commitLockedFileWrite({
      target: target,
      filePath: filePath,
      workspace: workspace,
      sessionId: sessionId,
      agentId: context && context.agentId,
      originalHash: originalHash,
      newContent: diffOutcome.approvedContent ?? newContent,
      allowCreate: false,
      existed: true,
      checkpointLabel: 'Patches: ' + filePath
    });

    if (!patchResult || !patchResult.success) {
      var patchErrMsg = patchResult && patchResult.message ? patchResult.message : 'Patch failed under file lock.';
      yield {
        type: 'tool_result',
        tool: 'patch_file',
        success: false,
        file_path: filePath,
        message: patchErrMsg,
        conflict: patchResult && patchResult.conflict,
        diffSnapshot: diffOutcome.diffSnapshot
      };
      return;
    }

    yield {
      type: 'tool_result',
      tool: 'patch_file',
      success: true,
      file_path: filePath,
      message: 'File patched successfully: ' + filePath + (diffOutcome.partial ? ' (partial approval, respect rejected edits and recheck diagnostics)' : ''),
      partial: diffOutcome.partial,
      checkpoint_id: patchResult.checkpointId,
      diffSnapshot: diffOutcome.diffSnapshot
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'patch_file', success: false, message: err.message };
  }
}
