// ==========================================
// SEARCH FILES TOOL
// ==========================================

import * as path from 'path';
import * as ps from '../pathSecurity.js';
import * as sm from '../../context/knowledge/searchManager.js';
import * as th from '../shared/toolHelpers.js';

// Recursively search for files matching a glob pattern inside workspace or sandbox
export async function* searchFilesTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var pattern = (args && (args.glob_pattern || args.pattern)) || '*';
  var folderPath = (args && args.folder_path) || '.';
  yield { type: 'action', action: 'search_files', message: "Searching files: pattern='" + pattern + "' in '" + folderPath + "'" };
  try {
    var targetFolder = th.resolveToolPath(workspace, folderPath);
    var canonicalWs = ps.getCanonicalWorkspace(workspace);
    var canonicalSandbox = ps.getCanonicalSandboxRoot();
    var searchRoot = canonicalWs || workspace;
    var relSubDir = '';
    if (canonicalSandbox && ps.compareCanonicalPaths(targetFolder, canonicalSandbox)) {
      searchRoot = canonicalSandbox;
      relSubDir = path.relative(canonicalSandbox, targetFolder).replace(/\\/g, '/');
    } else if (searchRoot) {
      relSubDir = (folderPath === '.' || !folderPath) ? '' : path.relative(searchRoot, targetFolder).replace(/\\/g, '/');
    } else {
      relSubDir = folderPath === '.' ? '' : folderPath;
    }

    var matches = [];
    var searchError = null;
    try {
      var results = await sm.searchFiles(pattern, searchRoot, relSubDir);
      matches = results || [];
    } catch (err) {
      searchError = err ? (err.message || String(err)) : 'Search execution failed';
    }

    if (searchError) {
      yield { type: 'tool_result', tool: 'search_files', success: false, glob_pattern: pattern, pattern: pattern, folder_path: folderPath, message: searchError, matches: [] };
    } else {
      yield { type: 'tool_result', tool: 'search_files', success: true, glob_pattern: pattern, pattern: pattern, folder_path: folderPath, matches: matches };
    }
  } catch (err) {
    yield { type: 'tool_result', tool: 'search_files', success: false, message: err.message };
  }
}
