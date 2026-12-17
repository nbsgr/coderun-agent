// ==========================================
// CAPTURE CHILD IDENTITY BEFORE DISPATCH
// ==========================================
import * as cj from '../../repository/subagents/openChildJournal.js';

// Record the assigned prompt even if cancellation races with asynchronous setup.
export async function startChildJournal(record, context) {
  var identity = record.identity;
  var writer = await cj.openChildJournal(context, record.parentSessionId, record.journal);
  record.journal = writer;
  writer.record('child_prompt', {
    sessionId: record.sessionId, parentSessionId: record.parentSessionId, agentId: record.agentId,
    name: identity.name, role: identity.role, task: identity.task, context: identity.context,
    model: record.model, provider: record.provider, startedAt: record.startedAt, execution: identity.execution
  });
  await writer.flush();
}
