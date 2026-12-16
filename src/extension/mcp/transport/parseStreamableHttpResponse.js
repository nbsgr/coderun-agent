// ==========================================
// STREAMABLE HTTP & SSE JSON-RPC PARSER
// ==========================================

function tryParseJsonObject(text) {
  try {
    var obj = JSON.parse(text);
    return (obj && typeof obj === 'object') ? obj : null;
  } catch (err) {
    console.debug('[MCP HTTP] Non-JSON body skipped:', err ? err.message : err);
    return null;
  }
}

// Extract JSON-RPC payloads from Streamable HTTP text/event-stream frames
function extractSseJsonPayloads(rawText) {
  var lines = String(rawText || '').split(/\r?\n/);
  var dataChunkLines = [];
  var parsedMessages = [];

  function flushEventBlock() {
    if (dataChunkLines.length === 0) return;
    var combined = dataChunkLines.join('\n').trim();
    dataChunkLines = [];
    if (!combined || combined === '[DONE]') return;
    var parsedObj = tryParseJsonObject(combined);
    if (parsedObj) {
      parsedMessages.push(parsedObj);
    }
  }

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();
    if (!trimmed) {
      flushEventBlock();
      continue;
    }
    if (trimmed.indexOf('data:') === 0) {
      dataChunkLines.push(trimmed.slice(5).trim());
    }
  }
  flushEventBlock();
  return parsedMessages;
}

// Parse standard JSON or Streamable HTTP SSE POST responses into a single JSON-RPC object
export function extractJsonRpcFromHttpResponse(body, contentType, expectedRequestId) {
  var raw = String(body || '').trim();
  if (!raw) return null;

  var ct = String(contentType || '').toLowerCase();
  var isEventStream = ct.indexOf('text/event-stream') !== -1 ||
    /(?:^|\n)\s*(?:event|data):/.test(raw);

  var events = isEventStream ? extractSseJsonPayloads(raw) : [];
  if (!events.length) {
    var single = tryParseJsonObject(raw);
    if (!single) return null;
    events = [single];
  }

  if (expectedRequestId !== undefined && expectedRequestId !== null) {
    for (var i = events.length - 1; i >= 0; i--) {
      if (events[i].id === expectedRequestId) {
        return events[i];
      }
    }
    return null;
  }

  for (var j = events.length - 1; j >= 0; j--) {
    if (events[j].result !== undefined || events[j].error !== undefined) {
      return events[j];
    }
  }
  return events[events.length - 1];
}
