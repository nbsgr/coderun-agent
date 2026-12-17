// ==========================================
// IDEMPOTENT REPLAY OF INTERRUPTED CHAT TURNS
// ==========================================
import * as lj from '../../repository/chats/journal/listTurnJournals.js';
import * as rs from './recovery/recoverSingleTurn.js';

// A broken journal must not block unrelated conversations.
export async function recoverTurnJournals(context, save, onlyFile) {
  var files = onlyFile ? [onlyFile] : await lj.listTurnJournals(context);
  var failures = [];
  var restored = { messages: [] };
  for (var file of files) {
    try {
      var receipt = await rs.recoverSingleTurn(context, save, file);
      if (onlyFile) restored = receipt;
    } catch (error) {
      console.error('[RECOVERY] Failed journal:', error.message);
      failures.push(error.message);
    }
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return restored;
}
