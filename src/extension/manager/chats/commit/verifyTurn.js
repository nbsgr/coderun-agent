// ==========================================
// VERIFY EXPECTED RESPONSES AND TOOL PAIRS
// ==========================================
// Match each provider iteration and execution to its canonical conversation record.
export function verifyTurn(records, manifest) {
  var tools = new Set();
  var calls = new Set();
  var iterations = new Set();
  var assistant;
  for (var row of records) {
    if (row.role === 'assistant') {
      assistant = row;
      iterations.add(row.iteration);
      for (var call of row.tool_calls || []) calls.add(call.id);
    }
    if (row.role === 'tool' && row.result?.status !== 'pending' && (row.result != null || row.content != null)) tools.add(row.tool_call_id);
  }
  if (!assistant) throw new Error('Missing assistant history');
  for (var iteration of manifest.iterations) {
    if (!iterations.has(iteration)) throw new Error('Missing assistant iteration ' + iteration);
  }
  for (var id of manifest.calls) {
    if (!calls.has(id) || !tools.has(id)) throw new Error('Incomplete tool pair ' + id);
  }
  for (var resultId of manifest.results.keys()) {
    if (!tools.has(resultId)) throw new Error('Missing tool result ' + resultId);
  }
  attachTurnDetails(assistant, manifest);
}

// Child sessions stay separate from the parent messages used for model context.
export function attachTurnDetails(row, manifest) {
  if (manifest.children.size) row.childTurns = Array.from(manifest.children.values());
  if (manifest.permissions.length) row.permissions = manifest.permissions;
}
