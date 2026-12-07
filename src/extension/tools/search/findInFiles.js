// ==========================================
// FIND IN FILES TOOL
// ==========================================

import * as sm from '../../context/knowledge/searchManager.js';
import * as th from '../shared/toolHelpers.js';

// Search file contents across the workspace for a text query
export async function* findInFilesTool(args, context) {
  var workspace = th.extractWorkspace(context);
  var query = (args && args.query) || '';
  yield { type: 'action', action: 'find_in_files', message: "Searching file contents for: '" + query + "'" };
  if (!query) {
    yield { type: 'tool_result', tool: 'find_in_files', success: false, message: 'No query provided.' };
    return;
  }
  try {
    var results = await sm.searchContent(query, workspace);
    yield {
      type: 'tool_result',
      tool: 'find_in_files',
      success: true,
      query: query,
      results: results || [],
      message: results && results.length ? 'Found ' + results.length + ' file(s) with matches.' : 'No matches found.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'find_in_files', success: false, message: err.message };
  }
}
