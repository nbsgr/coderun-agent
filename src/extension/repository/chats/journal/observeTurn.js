// ==========================================
// TRACK DURABLE TURN EXPECTATIONS
// ==========================================
// Preserve independent stream evidence until commit or recovery verifies the iteration.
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
    var part = state.responses.get(data.iteration) || { chunks: [], signatures: {} };
    var chunk = data.chunk;
    part.chunks.push({ content: chunk.content, thinking: chunk.thinking });
    if (chunk.signature) {
      var block = chunk.blockIndex || 0;
      part.signatures[block] = (part.signatures[block] || '') + chunk.signature;
    }
    state.responses.set(data.iteration, part);
  }
  if (type === 'parent_iteration') {
    if (data.content || data.thinking) state.iterations.add(data.iteration);
    var response = state.responses.get(data.iteration) || { signatures: {} };
    response.parsed = data;
    // A normalized snapshot can itself be incomplete. Keep the deltas for comparison.
    state.responses.set(data.iteration, response);
  }
  if (type === 'tool_calls') {
    for (var call of data.calls) state.calls.set(call.id, call);
  }
  if (type === 'permission') state.permissions.push(data);
  if (type === 'tool_result') state.results.set(data.tcId, data);
}

// The same manifest is rebuilt from verified records after an interruption.
export function createManifest(id) {
  return { id, responses: new Map(), children: new Map(), iterations: new Set(), calls: new Map(), results: new Map(), permissions: [] };
}
