// ==========================================
// CAPTURE CHANGED RECORDS BEFORE WEBVIEW MEDIA REWRITING
// ==========================================
import * as cr from 'node:crypto';

// Keep one snapshot per message in the current turn, independent of webview delivery.
export function trackTurnHistory(state, event) {
  if (!Array.isArray(event.messages) || event.sessionId !== state.id) return;
  var changed = [];
  for (var i = event.messages.length - 1; i >= 0; i--) {
    var msg = event.messages[i];
    if (msg.role === 'user') break;
    if (!msg.msgId || (msg.role !== 'assistant' && msg.role !== 'tool')) continue;
    var body = JSON.stringify(msg);
    var hash = cr.createHash('sha256').update(body).digest('hex');
    if (state.hashes.get(msg.msgId) === hash) continue;
    state.hashes.set(msg.msgId, hash);
    changed.unshift(JSON.parse(body));
  }
  event.messages = changed;
  event.hostDelta = true;
  state.plan = event.plan;
  if (!changed.length) return;
  for (var record of changed) state.messages.set(record.msgId, record);
  state.journal.record('history', changed);
}
