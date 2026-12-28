// ==========================================
// OFFLINE PARENT AND CHILD PROVIDER
// ==========================================
var parentCount = 0;
var childCount = 0;

// Exit only in the isolated crash fixture, after the tool result has been flushed.
export async function streamChild(url, request) {
  var child = false;
  for (var message of JSON.parse(request.body).messages) {
    if (message.role === 'user' && String(message.content).includes('child task')) child = true;
  }
  var delta;
  if (child) {
    childCount++;
    if (process.argv[2] === 'crash' && childCount === 2) process.exit(23);
    delta = childCount === 1 ? {
      content: 'before tool', reasoning_content: 'first thought',
      tool_calls: [{ index: 0, id: 'provider_tool', type: 'function',
        function: { name: 'read_file', arguments: '{"file_path":"sample.txt"}' } }]
    } : { content: 'after tool', reasoning_content: 'last thought' };
  } else {
    parentCount++;
    var mode = process.argv[2];
    delta = parentCount === 1 ? {
      content: 'delegating',
      tool_calls: [{ index: 0, id: 'spawn', type: 'function', function: { name: 'spawn_subagent',
        arguments: JSON.stringify({ id: 'worker', name: 'Worker', role: 'coder', task: 'child task',
          context: 'exact context', execution: ['sync', 'wait', 'parallel', 'background'].includes(mode) ? mode : 'async' }) } }]
    } : { content: 'answer ' + parentCount, reasoning_content: 'thought ' + parentCount };
    if (mode === 'explicit' && parentCount === 2) {
      delta = { tool_calls: [{ index: 0, id: 'wait', type: 'function', function: {
        name: 'wait_for_subagent', arguments: '{"subagent_id":"worker"}'
      } }] };
    }
  }
  var chunk = { choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] };
  return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}
