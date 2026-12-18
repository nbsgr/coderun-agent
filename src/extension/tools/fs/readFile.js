// ==========================================
// READ FILE TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';

var MAX_READ_FILE_BYTES = 262144; // 256 KB limit to protect Extension Host RAM and LLM context window

// Read full UTF-8 contents of a file inside the workspace within a bounded byte cap
export async function* readFileTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  yield { type: 'action', action: 'read_file', message: 'Reading file: ' + filePath };
  try {
    // Validate workspace boundary before accessing disk
    var target = th.resolveToolPath(workspace, filePath);
    if (!existsSync(target)) {
      yield { type: 'tool_result', tool: 'read_file', success: false, message: 'File not found: ' + filePath };
      return;
    }
    var fileStat = await fs.stat(target);
    if (!fileStat.isFile()) {
      yield { type: 'tool_result', tool: 'read_file', success: false, file_path: filePath, message: 'Path is not a file: ' + filePath };
      return;
    }
    if (fileStat.size > MAX_READ_FILE_BYTES) {
      yield {
        type: 'tool_result',
        tool: 'read_file',
        success: false,
        file_path: filePath,
        size_bytes: fileStat.size,
        max_bytes: MAX_READ_FILE_BYTES,
        message: 'File exceeds read_file limit (' + fileStat.size + ' bytes > ' + MAX_READ_FILE_BYTES + ' bytes). Use read_file_lines with start_line and end_line to inspect specific ranges.'
      };
      return;
    }
    var content = await th.readBoundedUtf8File(target, MAX_READ_FILE_BYTES, 'read_file');
    yield { type: 'tool_result', tool: 'read_file', success: true, file_path: filePath, content: content };
  } catch (err) {
    console.error('[TOOL_EXEC] read_file failed:', err ? err.message : err);
    yield { type: 'tool_result', tool: 'read_file', success: false, message: err.message };
  }
}
