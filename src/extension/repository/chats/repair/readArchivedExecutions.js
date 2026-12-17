// ==========================================
// READ VERIFIED ARCHIVED TOOL EXECUTIONS
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as re from '../journal/readTurnEvents.js';

// Check every journal before making a plan. Ignore live and quarantined runs.
export async function readArchivedExecutions(root) {
  var dir = pa.join(root, 'chats', 'journal');
  var parents = new Map();
  for (var name of await fs.readdir(dir)) {
    if (!/\.(events|recovered)$/.test(name)) continue;
    for await (var event of re.readTurnEvents(pa.join(dir, name))) {
      var id = event.conversationId;
      var data = event.payload;
      if (event.type !== 'tool_result' || (data.sessionId && data.sessionId !== id)) continue;
      if (!/^cr_[a-zA-Z0-9_-]+$/.test(id) || !data.tcId) throw new Error('Invalid archived execution identity');
      var calls = parents.get(id) || new Map();
      // Ambiguous provider IDs must never be joined by position.
      calls.set(data.tcId, calls.has(data.tcId) ? null : data);
      parents.set(id, calls);
    }
  }
  return parents;
}
