// Only pause webview delivery. Process capture and the execution journal run independently.
var views = new WeakMap();

function key(sessionId, terminalId) {
  return JSON.stringify([sessionId, terminalId]);
}

export function deliver(view, event, send) {
  var terminalId = event.terminalId || event.taskId;
  if (!view || !terminalId || !event.sessionId) return send(event);
  var streams = views.get(view);
  if (!streams) {
    streams = new Map();
    views.set(view, streams);
  }
  var id = key(event.sessionId, terminalId);
  if (event.type === 'terminal_start') {
    var identity = { terminalId, sessionId: event.sessionId, runId: event.runId };
    streams.set(id, { paused: false, text: '', send, event: identity });
  }
  var stream = streams.get(id);
  if (!stream) return send(event);
  if (event.type === 'terminal_output' && stream.paused && typeof event.chunk === 'string') {
    stream.text += event.chunk;
    // Bound queued data even for a long-lived background process.
    if (stream.text.length >= 65536) flush(stream);
    return;
  }
  if (event.type === 'terminal_exit' || event.type === 'terminal_error') {
    flush(stream);
    streams.delete(id);
  }
  return send(event);
}

function flush(stream) {
  if (!stream.text) return;
  var event = stream.event;
  stream.send({ type: 'terminal_output', terminalId: event.terminalId || event.taskId,
    sessionId: event.sessionId, runId: event.runId, chunk: stream.text });
  stream.text = '';
}

export function setDelivery(view, message) {
  var stream = views.get(view)?.get(key(message.conversationId, message.terminalId));
  if (!stream || stream.event.runId !== message.runId) return;
  stream.paused = message.expanded === false;
  if (!stream.paused) flush(stream);
}
