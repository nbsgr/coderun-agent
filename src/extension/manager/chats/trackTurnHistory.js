// ==========================================
// CAPTURE CHANGED RECORDS BEFORE WEBVIEW MEDIA REWRITING
// ==========================================
import * as ut from 'node:util';

// Keep one snapshot per message in the current turn, independent of webview delivery.
export function trackTurnHistory(state, event) {
  if (!Array.isArray(event.messages) || event.sessionId !== state.id) return;
  var changed = [];
  for (var i = event.messages.length - 1; i >= 0; i--) {
    var msg = event.messages[i];
    if (msg.role === 'user') break;
    if (!msg.msgId || (msg.role !== 'assistant' && msg.role !== 'tool')) continue;
    // Continue reuses the user prompt, but provider iteration numbers restart at one.
    if (state.priorIds?.has(msg.msgId)) continue;
    if (msg.role === 'tool') {
      var raw = state.journal.manifest.results.get(msg.tool_call_id);
      if (raw && msg.result?.status !== 'pending') {
        msg = Object.assign({}, msg, { executionArguments: raw.args, rawResult: raw.result });
      }
    }
    // Compare with an independent snapshot. Skip serialization for unchanged outputs.
    if (ut.isDeepStrictEqual(state.messages.get(msg.msgId), msg)) continue;
    changed.push(structuredClone(msg));
  }
  changed.reverse();
  event.messages = changed;
  event.hostDelta = true;
  state.plan = event.plan;
  if (!changed.length) return;
  for (var record of changed) state.messages.set(record.msgId, record);
  state.journal.record('history', changed);
}
