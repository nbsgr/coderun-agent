// ==========================================
// WAIT FOR CHAT WRITERS BEFORE DELETION OR SHUTDOWN
// ==========================================
import * as ar from './chatAgentRunner.js';

// A running agent must release its journal before its records are removed.
export async function stopAndDrainRuns(id) {
  var pending = ar.pendingRuns(id);
  if (!pending.length) return;
  ar.stopChatSession(id ? { sessionId: id } : {});
  await Promise.all(pending);
}
