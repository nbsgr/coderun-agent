// ==========================================
// PROVIDER-SPECIFIC METADATA MUST STAY WITH ITS OWNER
// ==========================================
export function project(messages, iteration, previous) {
  var result = [];
  for (var original of messages) {
    if (original.iteration >= iteration && !previous?.has(original)) {
      result.push(original);
      continue;
    }
    var message = { ...original };
    if (message.role === 'assistant') {
      delete message.thinking;
      delete message.thinkingKey;
      delete message.signatures;
      delete message.reasoning_content;
      delete message.reasoning;
      if (message.tool_calls?.length) {
        message.tool_calls = [];
        for (var call of original.tool_calls) {
          message.tool_calls.push({ id: call.id, type: 'function', function: call.function });
        }
      }
    }
    if (message.images?.length || message.image || message.attachments?.length) {
      delete message.images;
      delete message.image;
      delete message.attachments;
      message.content = (message.content || '') + '\n[Prior media omitted after provider switch. Use text or DOM observations.]';
    }
    result.push(message);
  }
  return result;
}
