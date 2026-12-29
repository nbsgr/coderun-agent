// ==========================================
// FIND IN FILES TOOL
// ==========================================

import { existsSync } from 'fs';
import * as modes from '../permissionModes.js';
import * as sm from '../../context/knowledge/searchManager.js';
import * as ps from '../pathSecurity.js';
import * as th from '../shared/toolHelpers.js';

// Search file contents across the workspace or ~/.coderun/sandbox for a text query
export async function* findInFilesTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var query = (args && args.query) || '';
  var folderPath = (args && args.folder_path) || '';
  yield { type: 'action', action: 'find_in_files', message: "Searching file contents for: '" + query + "'" + (folderPath ? (' in ' + folderPath) : '') };
  if (!query) {
    yield { type: 'tool_result', tool: 'find_in_files', success: false, message: 'No query provided.' };
    return;
  }
  try {
    var searchRoot = th.extractWorkspace(workspace);
    var isSandbox = false;
    if (folderPath) {
      var targetFolder = th.resolveToolPath(workspace, folderPath);
      if (!existsSync(targetFolder)) {
        yield { type: 'tool_result', tool: 'find_in_files', success: false, message: 'Folder not found: ' + folderPath };
        return;
      }
      var canonicalSandbox = ps.getCanonicalSandboxRoot();
      if (canonicalSandbox && ps.compareCanonicalPaths(targetFolder, canonicalSandbox)) {
        isSandbox = true;
      }
      searchRoot = targetFolder;
    }

    function allowFile(path) {
      return modes.ordinaryPath(workspace, path, false);
    }
    var mode = modes.getPermissionMode(context?.sessionId);
    var results = await sm.searchContent(query, searchRoot, {
      allowFile: mode && mode !== 'fullAccess' ? allowFile : null,
      bypassIndex: Boolean(folderPath),
      isSandbox: isSandbox
    });
    yield {
      type: 'tool_result',
      tool: 'find_in_files',
      success: true,
      query: query,
      folder_path: folderPath || '.',
      results: results || [],
      message: results && results.length ? 'Found ' + results.length + ' file(s) with matches.' : 'No matches found.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'find_in_files', success: false, message: err.message };
  }
}
