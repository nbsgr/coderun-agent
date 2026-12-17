// ==========================================
// VERIFY TOOL IDENTITY AND BATCH ORDER
// ==========================================
import * as ut from 'node:util';

// Compare the original provider request and the actual dispatched arguments separately.
export function verifyToolPairs(rows, manifest) {
  var seen = new Set();
  for (var index = 0; index < rows.length; index++) {
    var parent = rows[index];
    if (parent.role === 'tool' && (manifest.calls.has(parent.tool_call_id) || seen.has(parent.tool_call_id))) {
      throw new Error('Unexpected tool result ' + parent.tool_call_id);
    }
    if (parent.role !== 'assistant') continue;
    var offset = index;
    for (var call of parent.tool_calls || []) {
      var tool = rows[++offset];
      if (!call.id || seen.has(call.id) || tool?.role !== 'tool' || tool.tool_call_id !== call.id ||
          tool.result?.status === 'pending' || (tool.result == null && tool.content == null)) {
        throw new Error('Incomplete tool pair ' + call.id);
      }
      seen.add(call.id);
      var expected = manifest.calls.get(call.id);
      var raw = manifest.results.get(call.id);
      if ((tool.result?.toolCallId && tool.result.toolCallId !== call.id) ||
          tool.tool_name !== call.function.name || (expected &&
          (expected.function.name !== call.function.name || !ut.isDeepStrictEqual(expected.function.arguments, call.function.arguments) ||
           !ut.isDeepStrictEqual(expected.originalArguments, call.originalArguments)))) {
        throw new Error('Tool request mismatch ' + call.id);
      }
      if (raw && (raw.toolName !== tool.tool_name || !ut.isDeepStrictEqual(raw.args, tool.executionArguments) ||
          !ut.isDeepStrictEqual(raw.result, tool.rawResult))) throw new Error('Tool execution mismatch ' + call.id);
    }
    // Skip the validated result rows. Any other occurrence of the ID is a duplicate.
    index = offset;
  }
  for (var id of manifest.calls.keys()) {
    if (!seen.has(id)) throw new Error('Incomplete tool pair ' + id);
  }
  for (var resultId of manifest.results.keys()) {
    if (!seen.has(resultId)) throw new Error('Missing tool result ' + resultId);
  }
}
