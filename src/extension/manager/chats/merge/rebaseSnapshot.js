// ==========================================
// REBASE ONLY INDEPENDENT UNSAVED USER PROMPTS
// ==========================================
import * as ut from 'node:util';

// Never restore sequenced rows removed by an explicit edit or rewind.
export function rebaseSnapshot(stored, incoming) {
  var rows = stored.messages || [];
  var existing = new Map();
  var bySequence = new Map();
  var next = Number(stored._nextSeq) || 1;
  for (var row of rows) {
    if (row.seq) bySequence.set(row.seq, row);
    if (row.msgId) existing.set(row.msgId, row);
    next = Math.max(next, (Number(row.seq) || 0) + 1);
  }
  var additions = [];
  for (var message of incoming.messages || []) {
    // Only a matching host sequence can anchor a legacy row without an ID.
    var match = message.msgId ? existing.get(message.msgId) : bySequence.get(message.seq);
    if (match) {
      if (match.role !== message.role || (message.role === 'user' && !ut.isDeepStrictEqual(match.content, message.content))) {
        throw new Error('Conflicting conversation snapshot');
      }
      continue;
    }
    if (!message.msgId || message.seq || message.role !== 'user') throw staleSnapshot();
    additions.push(Object.assign({}, message, { seq: next++ }));
    existing.set(message.msgId, message);
  }
  if (!additions.length) throw staleSnapshot();
  return Object.assign({}, stored, { messages: rows.concat(additions), _nextSeq: next });
}

// Resending the identical revision cannot resolve an optimistic concurrency conflict.
function staleSnapshot() {
  return Object.assign(new Error('Stale conversation revision'), { code: 'STALE_SNAPSHOT' });
}
