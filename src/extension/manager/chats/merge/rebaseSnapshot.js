// ==========================================
// REBASE ONLY INDEPENDENT UNSAVED USER PROMPTS
// ==========================================
// Never restore sequenced rows removed by an explicit edit or rewind.
export function rebaseSnapshot(stored, incoming) {
  var rows = stored.messages || [];
  var existing = new Map();
  var next = Number(stored._nextSeq) || 1;
  for (var row of rows) {
    if (row.msgId) existing.set(row.msgId, row);
    next = Math.max(next, (Number(row.seq) || 0) + 1);
  }
  var additions = [];
  for (var message of incoming.messages || []) {
    var match = existing.get(message.msgId);
    if (match) {
      if (match.role !== message.role || (message.role === 'user' && match.content !== message.content)) {
        throw new Error('Conflicting conversation snapshot');
      }
      continue;
    }
    if (!message.msgId || message.seq || message.role !== 'user') throw new Error('Stale conversation revision');
    additions.push(Object.assign({}, message, { seq: next++ }));
    existing.set(message.msgId, message);
  }
  if (!additions.length) throw new Error('Stale conversation revision');
  return Object.assign({}, stored, { messages: rows.concat(additions), _nextSeq: next });
}
