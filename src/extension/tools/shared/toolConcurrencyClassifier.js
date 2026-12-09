// ==========================================
// MCP & STATEFUL TOOL CONCURRENCY CLASSIFIER
// ==========================================

var READ_ONLY_PREFIXES = [
  'read_',
  'list_',
  'get_',
  'search_',
  'find_',
  'open_nodes',
  'read_graph',
  'http_get',
  'fetch_'
];

var STATEFUL_OR_UI_TOKENS = [
  'click',
  'type',
  'fill',
  'select',
  'navigate',
  'hover',
  'drag',
  'press',
  'scroll',
  'screenshot',
  'create',
  'update',
  'write',
  'edit',
  'patch',
  'add',
  'append',
  'insert',
  'set',
  'post',
  'put',
  'delete',
  'remove',
  'drop',
  'destroy',
  'truncate',
  'execute',
  'exec',
  'command',
  'terminal',
  'shell',
  'bash',
  'run_',
  'kill',
  'terminate',
  'shutdown',
  'reboot',
  'eval',
  'evaluate',
  'merge',
  'push',
  'commit',
  'branch',
  'fork'
];

// Classify whether an MCP tool is pure read-only parallel-safe or must be serialized
export function classifyMcpToolConcurrency(toolName, description, annotations) {
  var name = String(toolName || '').toLowerCase();
  var desc = String(description || '').toLowerCase();

  for (var si = 0; si < STATEFUL_OR_UI_TOKENS.length; si++) {
    if (name.indexOf(STATEFUL_OR_UI_TOKENS[si]) !== -1) {
      return { readOnly: false, concurrency: 'serialized', workspaceAccess: 'write' };
    }
  }

  if (annotations && annotations.readOnlyHint === true) {
    return { readOnly: true, concurrency: 'parallel-safe', workspaceAccess: 'read' };
  }

  for (var ri = 0; ri < READ_ONLY_PREFIXES.length; ri++) {
    if (name.indexOf(READ_ONLY_PREFIXES[ri]) === 0) {
      return { readOnly: true, concurrency: 'parallel-safe', workspaceAccess: 'read' };
    }
  }

  if (desc.indexOf('read-only') !== -1 || desc.indexOf('read only') !== -1) {
    return { readOnly: true, concurrency: 'parallel-safe', workspaceAccess: 'read' };
  }

  return { readOnly: false, concurrency: 'serialized', workspaceAccess: 'write' };
}
