// ==========================================
// GET FILE INFO TOOL
// ==========================================

import * as fs from 'fs/promises';
import * as th from '../shared/toolHelpers.js';

// Return size, timestamps, and file/directory type metadata for a workspace path
export async function* getFileInfoTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var filePath = (args && args.file_path) || '';
  yield { type: 'action', action: 'get_file_info', message: 'Getting file info: ' + filePath };
  try {
    var target = th.resolveToolPath(workspace, filePath);
    try {
      await fs.lstat(target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      yield { type: 'tool_result', tool: 'get_file_info', success: false, info: { file_path: filePath, exists: false }, message: 'Path not found: ' + filePath };
      return;
    }
    var stat = await fs.stat(target);
    var info = {
      file_path: filePath,
      exists: true,
      is_file: stat.isFile(),
      is_directory: stat.isDirectory(),
      size: stat.size,
      modified: stat.mtime.toISOString(),
      created: stat.birthtime.toISOString()
    };
    yield { type: 'tool_result', tool: 'get_file_info', success: true, info: info };
  } catch (err) {
    yield { type: 'tool_result', tool: 'get_file_info', success: false, message: err.message };
  }
}
