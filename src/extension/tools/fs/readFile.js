// ==========================================
// READ FILE TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as th from '../shared/toolHelpers.js';

// Read full UTF-8 contents of a file inside the workspace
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
    var content = await fs.readFile(target, 'utf-8');
    yield { type: 'tool_result', tool: 'read_file', success: true, file_path: filePath, content: content };
  } catch (err) {
    yield { type: 'tool_result', tool: 'read_file', success: false, message: err.message };
  }
}
