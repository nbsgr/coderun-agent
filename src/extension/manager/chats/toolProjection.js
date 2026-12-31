// Only committed rows with stable identities can be fetched independently.
function compactArgs(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  var out = {};
  for (var key of ['path', 'file_path', 'folder_path', 'target_file', 'command', 'cmd', 'commandLine',
    'start_line', 'end_line', 'query', 'pattern', 'url', 'name', 'id', 'agentId', 'subagent_id',
    'server_id', 'question', 'glob_pattern', 'dir_path', 'directory_path', 'regex', 'package_name', 'background', 'is_background', 'isDaemon', 'execution', 'target', 'task_id', 'text', 'message', 'terminal']) {
    var field = value?.[key];
    if (typeof field === 'string') out[key] = field.slice(0, 180);
    else if (typeof field === 'number' || typeof field === 'boolean') out[key] = field;
  }
  return out;
}

function compactCall(call) {
  if (!call) return call;
  var target = call.function || call;
  var small = { name: target.name, arguments: compactArgs(target.arguments) };
  if (call.function) {
    var header = { id: call.id, type: call.type, index: call.index, function: small };
    if (call.providerCallId) header.providerCallId = call.providerCallId;
    return header;
  }
  return { ...small, id: call.id, index: call.index };
}

export function project(row) {
  if (!row?.msgId || !Number.isSafeInteger(row.seq) || row.seq < 1 || row.toolProjection) return row;
  if (row.role === 'assistant' && Array.isArray(row.tool_calls) && row.tool_calls.length) {
    return { ...row, toolProjection: true, tool_calls: row.tool_calls.map(compactCall) };
  }
  if (row.role !== 'tool' || !row.result || !row.tool_call_id) return row;
  var out = { role: row.role, msgId: row.msgId, seq: row.seq, tool_name: row.tool_name,
    tool_call_id: row.tool_call_id, toolProjection: true, content: '', result: {} };
  for (var key of ['runId', 'turnId', 'timestamp', 'createdAt', 'name', 'iteration', 'status']) {
    if (Object.hasOwn(row, key)) out[key] = row[key];
  }
  for (var field of ['success', 'status', 'outcomeStatus', 'denied', 'rejected', 'cancelled', 'canceled',
    'stopped', 'agentId', 'subagent_id', 'id', 'task_id', 'taskId', 'background', 'checkpoint_id',
    'file_path', 'folder_path', 'name', 'role', 'terminal', 'exit_code', 'exitCode', 'error', 'message']) {
    var value = row.result[field];
    if (typeof value === 'string') out.result[field] = value.slice(0, 300);
    else if (typeof value === 'number' || typeof value === 'boolean') out.result[field] = value;
  }
  if (typeof row.media?.filePath === 'string' && row.media.filePath.length <= 2048 && !row.media.filePath.startsWith('data:')) {
    out.media = { filePath: row.media.filePath, type: row.media.type };
  }
  if (row.result.args) out.result.args = compactArgs(row.result.args);
  return out;
}

export function assignedHeaders(messages, assignments) {
  var seq = new Map();
  for (var pair of assignments || []) seq.set(pair.msgId, pair.seq);
  var headers = [];
  for (var row of messages || []) {
    if (!seq.has(row.msgId)) continue;
    var projected = project({ ...row, seq: seq.get(row.msgId) });
    if (projected.toolProjection) headers.push(projected);
  }
  return headers;
}

export function conversation(conv) {
  if (!Array.isArray(conv?.messages)) return conv;
  return { ...conv, messages: conv.messages.map(project) };
}

// Restore authoritative rows under the snapshot writer lock before any migration or comparison.
export function restore(existing, incoming) {
  if (!incoming || !Array.isArray(incoming.messages)) return incoming;
  var originals;
  for (var row of incoming.messages || []) {
    if (!row?.toolProjection) continue;
    if (!originals) {
      originals = new Map();
      for (var saved of existing?.messages || []) originals.set(saved.seq, saved);
    }
    var original = originals.get(row.seq);
    if (!original || original.msgId !== row.msgId || original.role !== row.role) {
      var error = new Error('Tool detail reference changed. Reload the conversation.');
      error.code = 'STALE_SNAPSHOT';
      throw error;
    }
  }
  if (!originals) return incoming;
  function full(message) {
    return message?.toolProjection ? originals.get(message.seq) : message;
  }
  return { ...incoming, messages: incoming.messages.map(full) };
}
