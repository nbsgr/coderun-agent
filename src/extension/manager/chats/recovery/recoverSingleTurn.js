// ==========================================
// ISOLATED CHECKSUM VERIFIED TURN RECOVERY
// ==========================================
import * as hr from '../hookHistory.js';
import * as lj from '../../../repository/chats/journal/listTurnJournals.js';
import * as re from '../../../repository/chats/journal/readTurnEvents.js';
import * as ev from './recoverEvent.js';
import * as rt from './reconcileRecoveredTools.js';

// Keep the damaged source until the verified prefix has been durably accepted.
export async function recoverSingleTurn(context, save, file) {
  var state = { messages: new Map(), partial: new Map(), batches: [] };
  var damage;
  try {
    for await (var event of re.readTurnEvents(file)) ev.recoverEvent(state, event);
  } catch (error) {
    if (!error.journalDamage) throw error;
    damage = error;
  }
  var records = [];
  if (!state.finished) {
    rt.reconcileRecoveredTools(state);
    // Append after reconciliation so a failed turn never owns pending tool results.
    if (state.failure) state.messages.set(state.failure.msgId, state.failure);
    records = Array.from(state.messages.values());
    var updates = records.slice();
    if (state.hooks?.size) {
      // A continuation owns an existing prompt. Never echo its partial patch as a new message.
      var prompt = state.messages.get(state.hookPromptId);
      var patch = prompt || { role: 'user', msgId: state.hookPromptId };
      for (var row of state.hooks.values()) {
        if (['queued', 'running'].includes(row.status)) row.status = 'interrupted';
      }
      patch.hookRuns = hr.merge(patch.hookRuns, Array.from(state.hooks.values()));
      if (!prompt) updates.push(patch);
    }
    if (updates.length) {
      var result = await save({ conversationId: state.id, delta: { upsertMessages: updates } }, null, context);
      if (!result.ok || result.conflicts?.length) throw new Error('Unresolved history recovery for ' + state.id);
      for (var assignment of result.seqAssigns || []) {
        if (state.messages.has(assignment.msgId)) state.messages.get(assignment.msgId).seq = assignment.seq;
      }
    }
  }
  if (damage) {
    await lj.markRecovered(file, true);
    throw new Error((state.id || 'Unknown chat') + ': verified prefix recovered, original retained. ' + damage.message);
  }
  if (state.id) await lj.markRecovered(file);
  return { messages: records, revision: result?.conversation?.revision, totalMessageCount: result?.totalMessageCount };
}
