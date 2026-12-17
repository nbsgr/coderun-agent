// ==========================================
// RESTORE UNDISPATCHED PROVIDER CALLS
// ==========================================
// A crash may precede batch normalization. Keep raw arguments even if they end mid-JSON.
export function restoreStreamedCalls(state, partial) {
  if (!partial.tool_calls?.length) return;
  for (var batch of state.batches) {
    if (batch.iteration === partial.iteration) {
      delete partial.tool_calls;
      return;
    }
  }
  var calls = [];
  for (var call of partial.tool_calls) {
    if (!call) continue;
    // A separate run-scoped key avoids attaching an older output to a reused provider ID.
    calls.push(Object.assign({}, call, {
      providerCallId: call.id,
      originalArguments: call.function.arguments,
      id: 'partial_' + state.run + '_' + partial.iteration + '_' + calls.length
    }));
  }
  partial.tool_calls = calls;
  state.batches.push({ iteration: partial.iteration, calls });
}
