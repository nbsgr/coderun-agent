// ==========================================
// ORDER RESULTS BY ASSISTANT CALL ID
// ==========================================
// Keep every record. Refuse ambiguous identities instead of picking a result by position.
export function orderToolPairs(rows) {
  var tools = new Map();
  var calls = new Set();
  for (var row of rows) {
    if (row.role === 'tool' && row.tool_call_id) {
      if (tools.has(row.tool_call_id)) throw new Error('Duplicate tool result ' + row.tool_call_id);
      tools.set(row.tool_call_id, row);
    }
    if (row.role !== 'assistant') continue;
    for (var call of row.tool_calls || []) {
      if (!call.id || calls.has(call.id)) throw new Error('Ambiguous tool call ' + call.id);
      calls.add(call.id);
    }
  }
  var ordered = [];
  for (var message of rows) {
    if (message.role === 'tool' && calls.has(message.tool_call_id)) continue;
    ordered.push(message);
    if (message.role !== 'assistant') continue;
    for (var request of message.tool_calls || []) {
      var result = tools.get(request.id);
      if (result) ordered.push(result);
    }
  }
  return ordered;
}
