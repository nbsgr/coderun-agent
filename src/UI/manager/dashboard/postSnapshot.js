import * as pu from './pendingMutations.js';

// Track full saves through host debouncing as well as individual delta writes.
export function postSnapshot(message, records) {
  var token = globalThis.crypto.randomUUID();
  var ids = [];
  for (var record of records) {
    if (!record.id) continue;
    ids.push(record.id);
    pu.begin(record.id, token);
  }
  message.snapshotReceipt = { token, ids };
  try {
    window.VSCODE_API.postMessage(message);
  } catch (error) {
    for (var id of ids) pu.settle(id, token, true);
    throw error;
  }
}
