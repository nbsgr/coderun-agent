// ==========================================
// DURABLE PER SESSION CHILD EVENTS
// ==========================================
import * as cr from 'node:crypto';
import * as oj from '../chats/journal/openTurnJournal.js';

// Keep an independent checksummed stream even after the parent commits or closes.
export async function openChildJournal(context, parentId, parent) {
  var stream = await oj.openTurnJournal(context, parentId, cr.randomUUID(), true);
  if (!stream) return parent;
  function record(type, data) {
    stream.record(type, data);
    if (parent) parent.record(type, data);
  }
  async function flush() {
    await Promise.all([stream.flush(), parent?.flush()]);
  }
  async function finish() {
    await Promise.all([stream.close(true), parent?.flush()]);
  }
  return { context, record, flush, finish };
}
