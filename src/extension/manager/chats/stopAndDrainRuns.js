// ==========================================
// WAIT FOR CHAT WRITERS BEFORE DELETION OR SHUTDOWN
// ==========================================
import * as sr from '../subagents/subagentRegistry.js';
import * as lc from '../subagents/subagentLifecycleControl.js';
import * as ar from './chatAgentRunner.js';

// A running agent must release its journal before its records are removed.
export async function stopAndDrainRuns(id) {
  var pending = ar.pendingRuns(id);
  if (pending.length) ar.stopChatSession(id ? { sessionId: id } : {});
  if (id) lc.stopSubagents(id, 'Chat closed');
  else lc.stopAllSubagents('Extension shutdown');
  for (var child of Object.values(sr.getRegistryState().subagents)) {
    if (id && child.parentSessionId !== id && child.identity.rootSessionId !== id) continue;
    if (id && child.parentSessionId !== id && !child.result) lc.stopSubagents(child.parentSessionId, 'Chat closed');
    if (child.promise) pending.push(child.promise);
  }
  // Rejection must still block deletion, but only after all writers release their records.
  var failures = [];
  for (var settled of await Promise.allSettled(pending)) {
    if (settled.status === 'rejected') failures.push(settled.reason);
  }
  if (failures.length) throw new AggregateError(failures, '[CHAT] Failed to finish ' + failures.length + ' writer(s)');
}
