// ==========================================
// BOUNDED IDENTITIES FOR REPEATED OPERATIONS
// ==========================================
import * as cr from 'node:crypto';

export function operation(name, args) {
  var entries = [];
  for (var key of Object.keys(args || {}).sort()) {
    if (!key.startsWith('_')) entries.push([key, args[key]]);
  }
  return cr.createHash('sha256').update(JSON.stringify([name, entries])).digest('hex');
}

export function signature(key, output, revision) {
  return cr.createHash('sha256').update(JSON.stringify([key, output, revision])).digest('hex');
}

export function polling(name, result) {
  return /^(wait_for_subagent|subagent_status|terminal_status|terminal_input|readPage|ask_question|discover_tools)$/.test(name) ||
    ['running', 'pending', 'waiting'].includes(result?.status);
}

export function stalled(history, key) {
  if (!history || history.length < 3) return false;
  for (var period of [1, 2]) {
    if (history.length < period * 3 || history.at(-period).key !== key) continue;
    var matches = true;
    for (var index = 1; index <= period * 2; index++) {
      if (history.at(-index).signature !== history.at(-index - period).signature) matches = false;
    }
    if (matches) return true;
  }
  return false;
}
