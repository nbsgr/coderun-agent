import * as hr from '../hookHistory.js';
// ==========================================
// REJECT STALE OR DESTRUCTIVE CHAT SNAPSHOTS
// ==========================================
import * as sq from './checkSequence.js';
import * as ut from 'node:util';
import * as rb from './rebaseSnapshot.js';
import * as vm from './validateMessageMutation.js';

// Only a revision-checked delta may intentionally rewind history.
export function verifySnapshot(stored, incoming, options) {
  if (stored.id !== incoming.id) throw new Error('Conversation file identity mismatch');
  var revision = Number(stored.revision) || 0;
  if (Number.isInteger(options?.expectedRevision)) {
    if (options.expectedRevision !== revision) throw new Error('Stale conversation revision');
    return;
  }
  if (revision > (Number(incoming.revision) || 0)) {
    var rebased = rb.rebaseSnapshot(stored, incoming);
    for (var key of Object.keys(incoming)) delete incoming[key];
    Object.assign(incoming, rebased);
  }
  if ((Number(incoming.revision) || 0) !== revision) throw new Error('Unexpected conversation revision');
  var rows = incoming.messages || [];
  var last = 0;
  var ids = new Map();
  // Legacy interleaved sequences are stable anchors. Only new rows must exceed their maximum.
  for (var [position, row] of rows.entries()) {
    if (position < stored.messages.length) last = Math.max(last, Number(stored.messages[position]?.seq) || 0);
    else last = sq.checkSequence(last, row);
    if (!row?.msgId) continue;
    if (ids.has(row.msgId)) throw new Error('Duplicate message identity in conversation snapshot');
    ids.set(row.msgId, row);
  }
  for (var index = 0; index < stored.messages.length; index++) {
    var previous = stored.messages[index];
    var next = previous?.msgId ? ids.get(previous.msgId) : rows[index];
    // Older windows can send the same row without the ID assigned during migration.
    if (!next && !rows[index]?.msgId && previous.seq === rows[index]?.seq &&
        ut.isDeepStrictEqual(previous.content, rows[index]?.content)) {
      next = rows[index] = Object.assign({}, rows[index], { msgId: previous.msgId });
    }
    if (next && (next !== rows[index] || (previous.seq && next.seq && previous.seq !== next.seq))) {
      throw new Error('Conversation message order changed');
    }
    if (!next || next.role !== previous.role || vm.validateMessageMutation(previous, next) ||
        (previous.role === 'user' && !ut.isDeepStrictEqual(previous.content, next.content))) {
      throw new Error('Conflicting conversation snapshot. Reload before saving changes.');
    }
    if (previous.hookRuns) next.hookRuns = hr.merge(previous.hookRuns, next.hookRuns);
    if (previous.role === 'tool' && previous.result && next.result) {
      next.result = Object.assign({}, previous.result, next.result);
    }
    for (var field of Object.keys(previous)) {
      if (!Object.hasOwn(next, field)) next[field] = previous[field];
    }
  }
  incoming.revision = revision + 1;
  if (stored.recentMutations) incoming.recentMutations = stored.recentMutations;
}
