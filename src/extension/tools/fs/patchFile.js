// ==========================================
// PATCH FILE TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';
import * as fm from '../shared/fuzzyMatch.js';
import * as lw from '../shared/lockedFileWrite.js';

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
    var content = await fs.readFile(target, 'utf-8');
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

    var deferred = th.createDeferredPromise();
    var diffId = 'diff_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    yield {
      type: 'request_diff',
      id: diffId,
      tool: 'patch_file',
      file_path: filePath,
      original_content: content,
      new_content: newContent,
      is_new_file: false,
      deferred: deferred,
      sessionId: sessionId,
      agentId: context && context.agentId,
      parentAgentId: context && context.parentAgentId,
      parentSessionId: context && context.parentSessionId,
      rootSessionId: context && context.rootSessionId
    };

    var diffResult = await deferred.promise;
    if (!diffResult || !diffResult.accepted) {
      var patchRejectMsg = diffResult && diffResult.message ? diffResult.message : 'Patch rejected by user.';
      yield { type: 'tool_result', tool: 'patch_file', success: false, file_path: filePath, message: patchRejectMsg, rejected: true };
      return;
    }

    var patchResult = await lw.commitLockedFileWrite({
      target: target,
      filePath: filePath,
      workspace: workspace,
      sessionId: sessionId,
      agentId: context && context.agentId,
      originalHash: originalHash,
      newContent: newContent,
      allowCreate: false,
      existed: true,
      checkpointLabel: 'Patches: ' + filePath
    });

    if (!patchResult || !patchResult.success) {
      var patchErrMsg = patchResult && patchResult.message ? patchResult.message : 'Patch failed under file lock.';
      yield { type: 'tool_result', tool: 'patch_file', success: false, file_path: filePath, message: patchErrMsg, conflict: patchResult && patchResult.conflict };
      return;
    }

    yield { type: 'tool_result', tool: 'patch_file', success: true, file_path: filePath, message: 'File patched successfully: ' + filePath, checkpoint_id: patchResult.checkpointId };
  } catch (err) {
    yield { type: 'tool_result', tool: 'patch_file', success: false, message: err.message };
  }
}
