// ==========================================
// RESTORE MISSING EXECUTION FIELDS WITHOUT REPLACING HISTORY
// ==========================================
import * as ut from 'node:util';

// Require an unambiguous matching request and result in this chat.
export function enrichToolRecords(chat, evidence) {
  var requests = new Map();
  var results = new Map();
  for (var row of chat.messages) {
    for (var call of row.tool_calls || []) requests.set(call.id, requests.has(call.id) ? null : call.function?.name);
    var id = row.tool_call_id;
    if (row.role === 'tool' && id) results.set(id, results.has(id) ? null : row);
  }
  var count = 0;
  for (var [key, data] of evidence) {
    var tool = results.get(key);
    if (!data || !tool || !data.toolName || tool.tool_name !== data.toolName || requests.get(key) !== data.toolName) continue;
    var changed = false;
    for (var [field, value] of [['rawResult', data.result], ['executionArguments', data.args]]) {
      if (value === undefined) continue;
      if (Object.hasOwn(tool, field)) {
        if (!ut.isDeepStrictEqual(tool[field], value)) throw new Error('Conflicting execution evidence in ' + chat.id);
        continue;
      }
      tool[field] = value;
      changed = true;
    }
    if (changed) count++;
  }
  if (count) chat.revision = (Number(chat.revision) || 0) + 1;
  return count;
}
