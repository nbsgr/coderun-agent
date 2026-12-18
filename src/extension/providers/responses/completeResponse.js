// ==========================================
// RECONCILE FINAL RESPONSE ITEMS AND TERMINATION
// ==========================================
// Recover each output through the same indexed parser used for streaming.
export function completeResponse(event, parseItem, usage) {
  var chunk = usage ? { usage } : {};
  var output = event.response?.output || [];
  for (var index = 0; index < output.length; index++) {
    var part = parseItem({ output_index: index, item: output[index] }, true);
    if (!part) continue;
    if (part.content) chunk.content = (chunk.content || '') + part.content;
    if (part.thinking) {
      chunk.thinking = (chunk.thinking || '') + part.thinking;
      chunk.thinkingKey = part.thinkingKey;
    }
    if (part.tool_calls) chunk.tool_calls = (chunk.tool_calls || []).concat(part.tool_calls);
  }
  if (event.type === 'response.incomplete') {
    chunk.incompleteReason = event.response?.incomplete_details?.reason || 'unknown';
  }
  return Object.keys(chunk).length ? chunk : null;
}
