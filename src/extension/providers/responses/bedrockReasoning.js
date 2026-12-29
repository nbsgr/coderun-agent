// Store opaque reasoning with the assistant's existing journaled signatures.
// Only replay it to the same Bedrock profile, for the original tool calls.
export var block = 'bedrockResponses';

function reasoningItem(item, fallback) {
  var output = { type: 'reasoning', summary: [] };
  if (typeof item.id === 'string') output.id = item.id;
  if (typeof item.encrypted_content === 'string' && item.encrypted_content) {
    output.encrypted_content = item.encrypted_content;
  } else {
    var content = [];
    for (var part of Array.isArray(item.content) ? item.content : []) {
      if (part?.type === 'reasoning_text' && typeof part.text === 'string') {
        content.push({ type: 'reasoning_text', text: part.text });
      }
    }
    if (!content.length && fallback) content.push({ type: 'reasoning_text', text: fallback });
    if (!content.length) return null;
    output.content = content;
  }
  return output;
}

export function createCollector(config) {
  var items = new Map();
  var text = new Map();

  function capture(index, item) {
    if (!item || !['reasoning', 'function_call'].includes(item.type)) return;
    var previous = items.get(index);
    if (item.type === 'function_call') {
      items.set(index, { type: item.type, call_id: item.call_id || previous?.call_id });
      return;
    }
    items.set(index, {
      type: item.type, id: item.id || previous?.id,
      encrypted_content: item.encrypted_content || previous?.encrypted_content,
      content: item.content?.length ? item.content : previous?.content
    });
  }

  function accept(event, chunk) {
    var index = event.output_index ?? 0;
    if (event.item) capture(index, event.item);
    if (chunk?.thinking && event.type.startsWith('response.reasoning')) {
      text.set(index, (text.get(index) || '') + chunk.thinking);
      if (!items.has(index)) capture(index, { type: 'reasoning', id: event.item_id });
    }
    if (event.type !== 'response.completed') return null;
    var output = event.response?.output || [];
    for (var i = 0; i < output.length; i++) capture(i, output[i]);
    var pending = [];
    var groups = [];
    for (var position of Array.from(items.keys()).sort(compareIndex)) {
      var item = items.get(position);
      if (item.type === 'reasoning') {
        var reasoning = reasoningItem(item, text.get(position));
        if (reasoning) pending.push(reasoning);
      } else if (item.call_id && pending.length) {
        groups.push({ callId: item.call_id, items: pending });
        pending = [];
      }
    }
    if (!groups.length) return null;
    return JSON.stringify({ model: config.model, endpoint: config.baseUrl, groups });
  }

  return { accept };
}

function compareIndex(a, b) {
  return a - b;
}

export function readGroups(config, message) {
  var groups = new Map();
  var saved = message.signatures?.[block];
  if (!config?.bedrockResponses || typeof saved !== 'string') return groups;
  try {
    var data = JSON.parse(saved);
    if (data.model !== config.model || data.endpoint !== config.baseUrl || !Array.isArray(data.groups)) return groups;
    for (var group of data.groups) {
      if (!group?.callId || !Array.isArray(group.items)) continue;
      var clean = [];
      for (var item of group.items) {
        if (item?.type !== 'reasoning') continue;
        var reasoning = reasoningItem(item);
        if (reasoning) clean.push(reasoning);
      }
      groups.set(group.callId, clean);
    }
  } catch {
    // A damaged optional signature must not prevent loading the conversation.
    groups.clear();
  }
  return groups;
}
