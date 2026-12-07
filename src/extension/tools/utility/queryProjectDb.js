// ==========================================
// QUERY PROJECT KNOWLEDGE DB TOOL
// ==========================================

import * as pk from '../../context/knowledge/projectKnowledge.js';

// Run a read-only SELECT SQL query on the SQLite project knowledge index
export async function* queryProjectDbTool(args) {
  var sqlQuery = String((args && args.sql_query) || '').trim();
  yield { type: 'action', action: 'query_project_db', message: 'Querying project database: ' + sqlQuery };

  var upper = sqlQuery.toUpperCase();
  if (!upper.startsWith('SELECT') || upper.includes('INSERT ') || upper.includes('UPDATE ') || upper.includes('DELETE ') || upper.includes('DROP ') || upper.includes('ALTER ') || upper.includes('ATTACH ') || upper.includes('PRAGMA ')) {
    yield { type: 'tool_result', tool: 'query_project_db', success: false, message: 'Only SELECT queries are permitted on the project database.' };
    return;
  }

  try {
    var results = pk.queryProjectDb(sqlQuery);
    yield {
      type: 'tool_result',
      tool: 'query_project_db',
      success: true,
      results: results,
      message: 'Executed SQL query successfully. Returned ' + results.length + ' rows.'
    };
  } catch (err) {
    yield { type: 'tool_result', tool: 'query_project_db', success: false, message: err.message };
  }
}
