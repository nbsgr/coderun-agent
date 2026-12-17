// ==========================================
// VERIFY EXPECTED RESPONSES AND TOOL PAIRS
// ==========================================
import * as cr from './checkResponse.js';
import * as vp from './verifyToolPairs.js';

// Match each provider iteration and execution to its canonical conversation record.
export function verifyTurn(records, manifest) {
  var rows = Array.from(records);
  vp.verifyToolPairs(rows, manifest);
  var iterations = new Set();
  var assistant;
  for (var row of rows) {
    if (row.role === 'assistant') {
      assistant = row;
      cr.checkResponse(row, manifest.responses?.get(row.iteration), false);
      iterations.add(row.iteration);
    }
  }
  if (!assistant) throw new Error('Missing assistant history');
  for (var iteration of manifest.iterations) {
    if (!iterations.has(iteration)) throw new Error('Missing assistant iteration ' + iteration);
  }
  attachTurnDetails(assistant, manifest);
}

// Child sessions stay separate from the parent messages used for model context.
export function attachTurnDetails(row, manifest) {
  if (manifest.children.size) row.childTurns = Array.from(manifest.children.values());
  if (manifest.permissions.length) row.permissions = manifest.permissions;
}
