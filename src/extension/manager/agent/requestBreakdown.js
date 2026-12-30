// ==========================================
// LOCAL INPUT ESTIMATES WITHOUT MESSAGE CONTENT
// ==========================================
export function estimate(messages, tools) {
  var sizes = { system: 0, conversation: 0, observations: 0, builtins: 0, mcp: 0 };
  for (var message of messages) {
    var group = message.role === 'system' ? 'system' : message.role === 'tool' ? 'observations' : 'conversation';
    var content = message.content;
    sizes[group] += typeof content === 'string' ? content.length : 0;
  }
  for (var tool of tools || []) {
    var key = tool.function?.name?.startsWith('mcp__') ? 'mcp' : 'builtins';
    sizes[key] += JSON.stringify(tool).length;
  }
  for (var part of Object.keys(sizes)) sizes[part] = Math.ceil(sizes[part] / 3.8);
  return sizes;
}
