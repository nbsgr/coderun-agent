// ==========================================
// LIST DIRECTORY TOOL
// ==========================================

import * as fs from 'fs/promises';
import * as th from '../shared/toolHelpers.js';

// List immediate file and subdirectory entries inside a workspace folder
export async function* listDirectoryTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var folderPath = (args && args.folder_path) || '.';
  yield { type: 'action', action: 'list_directory', message: 'Listing directory: ' + folderPath };
  try {
    var target = th.resolveToolPath(workspace, folderPath);
    var list = await fs.readdir(target, { withFileTypes: true });
    var entries = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      entries.push({ name: item.name, type: item.isDirectory() ? 'directory' : 'file' });
    }
    yield { type: 'tool_result', tool: 'list_directory', success: true, folder_path: folderPath, entries: entries };
  } catch (err) {
    yield { type: 'tool_result', tool: 'list_directory', success: false, message: err.message };
  }
}
