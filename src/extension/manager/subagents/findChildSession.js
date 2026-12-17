// ==========================================
// LOOK UP LIVE AND RESTORED CHILD SESSIONS
// ==========================================
import * as sr from './subagentRegistry.js';
import * as sc from './subagentControlService.js';

// Prefer the exact session. A reusable worker name resolves to the latest execution in this parent.
export async function findChildSession(id, parent, context) {
  var current = sr.getSubagent(id, parent);
  if (current && !current.result) return current;
  if (current?.promise) await current.promise;
  var latest;
  var rows = await sc.listSubagentsWithTraces(parent, context);
  for (var row of rows) {
    if (row.sessionId === id) return row;
    if (row.agentId !== id && row.id !== id) continue;
    if (!latest || row.startedAt >= latest.startedAt) latest = row;
  }
  return latest || current;
}
