// ==========================================
// PRESERVE OMITTED CHATS AND VALIDATE INLINE REVISIONS
// ==========================================
import * as sq from './checkSequence.js';
import * as vs from './verifySnapshot.js';

// Full webview saves can omit inactive chats. Only explicit deletion removes a chat.
export function verifyInlineSnapshots(previous, records, options) {
  var priorIds = new Set();
  for (var prior of previous) priorIds.add(prior.id);
  var current = new Map();
  var revisions = Object.create(null);
  for (var row of records) {
    if (!row?.id) throw new Error('Missing conversation identity');
    if (current.has(row.id)) throw new Error('Duplicate conversation identity');
    if (options.snapshot && !priorIds.has(row.id)) {
      var last = 0;
      for (var message of row.messages || []) last = sq.checkSequence(last, message);
    }
    current.set(row.id, row);
  }
  for (var stored of previous) {
    var incoming = current.get(stored.id);
    if (!incoming || (options.dirtyIds && !Object.hasOwn(options.dirtyIds, stored.id))) {
      current.set(stored.id, stored);
      continue;
    }
    if (options.snapshot) {
      vs.verifySnapshot(stored, incoming);
      revisions[stored.id] = incoming.revision;
    }
  }
  return { records: Array.from(current.values()), revisions };
}
