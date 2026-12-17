// ==========================================
// TRACK DURABLE TURN EXPECTATIONS
// ==========================================
// Track identities incrementally without retaining another copy of streamed text.
export function observeTurn(state, type, data) {
  if (data?.sessionId && data.sessionId !== state.id) {
    var child = state.children.get(data.sessionId);
    if (!child) {
      child = { sessionId: data.sessionId, status: 'interrupted', events: [] };
      state.children.set(data.sessionId, child);
    }
    if (type === 'child_result') child.status = data.status;
    child.events.push({ type, data });
    return;
  }
  if (type === 'chunk' && (data.chunk.content || data.chunk.thinking || data.chunk.signature)) {
    state.iterations.add(data.iteration);
  }
  if (type === 'tool_calls') {
    for (var call of data.calls) state.calls.set(call.id, call);
  }
  if (type === 'permission') state.permissions.push(data);
  if (type === 'tool_result') state.results.set(data.tcId, data);
}

// The same manifest is rebuilt from verified records after an interruption.
export function createManifest(id) {
  return { id, children: new Map(), iterations: new Set(), calls: new Map(), results: new Map(), permissions: [] };
}
