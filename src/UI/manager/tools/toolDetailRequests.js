var pending = new Map();

export function reference(assistant, index, tool) {
  if (!assistant?.toolProjection && !tool?.toolProjection) return null;
  var ref = {};
  if (assistant?.toolProjection) {
    ref.assistant = { seq: assistant.seq, msgId: assistant.msgId, index, callId: assistant.tool_calls[index].id || '' };
  }
  if (tool?.toolProjection) ref.tool = { seq: tool.seq, msgId: tool.msgId, callId: tool.tool_call_id };
  return ref;
}

export function request(entry) {
  var conversationId = entry.group.ctx.convId;
  var requestId = globalThis.crypto.randomUUID();
  entry.requestId = requestId;
  function start(resolve, reject) {
    function timeout() {
      pending.delete(requestId);
      reject(new Error('Timed out reading tool details'));
    }
    var timer = setTimeout(timeout, 30000);
    pending.set(requestId, { conversationId, timer, resolve, reject });
    try {
      window.VSCODE_API.postMessage({ type: 'requestToolDetails', conversationId, requestId, ...entry.ref });
    } catch (error) {
      clearTimeout(timer);
      pending.delete(requestId);
      reject(error);
    }
  }
  return new Promise(start);
}

export function cancel(entry) {
  var record = pending.get(entry?.requestId);
  if (!record) return;
  clearTimeout(record.timer);
  pending.delete(entry.requestId);
  record.resolve(null);
}

export function receive(message) {
  var record = pending.get(message.requestId);
  if (!record || record.conversationId !== message.conversationId) return;
  clearTimeout(record.timer);
  pending.delete(message.requestId);
  if (message.error) record.reject(new Error(message.error));
  else record.resolve(message);
}
