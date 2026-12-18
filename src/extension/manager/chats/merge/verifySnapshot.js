// ==========================================
// REJECT STALE OR DESTRUCTIVE CHAT SNAPSHOTS
// ==========================================
import * as vm from './validateMessageMutation.js';

// Only a revision-checked delta may intentionally rewind history.
export function verifySnapshot(stored, incoming, options) {
  if (stored.id !== incoming.id) throw new Error('Conversation file identity mismatch');
  var revision = Number(stored.revision) || 0;
  if (Number.isInteger(options?.expectedRevision)) {
    if (options.expectedRevision !== revision) throw new Error('Stale conversation revision');
    return;
  }
  if (revision > (Number(incoming.revision) || 0)) throw new Error('Stale conversation revision');
  var rows = incoming.messages || [];
  var ids = new Map();
  for (var row of rows) {
    if (!row?.msgId) continue;
    if (ids.has(row.msgId)) throw new Error('Duplicate message identity in conversation snapshot');
    ids.set(row.msgId, row);
  }
  for (var index = 0; index < stored.messages.length; index++) {
    var previous = stored.messages[index];
    var next = previous?.msgId ? ids.get(previous.msgId) : rows[index];
    // Older windows can send the same row without the ID assigned during migration.
    if (!next && !rows[index]?.msgId && previous.seq === rows[index]?.seq &&
        previous.content === rows[index]?.content) {
      next = rows[index] = Object.assign({}, rows[index], { msgId: previous.msgId });
    }
    if (!next || next.role !== previous.role || vm.validateMessageMutation(previous, next) ||
        (previous.role === 'user' && JSON.stringify(previous.content) !== JSON.stringify(next.content))) {
      throw new Error('Conflicting conversation snapshot. Reload before saving changes.');
    }
    if (previous.role === 'tool' && previous.result && next.result) {
      next.result = Object.assign({}, previous.result, next.result);
    }
    for (var field of Object.keys(previous)) {
      if (!Object.hasOwn(next, field)) next[field] = previous[field];
    }
  }
}
