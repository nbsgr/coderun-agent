// ==========================================
// INCREMENTAL MCP HTTP EVENT DECODER
// ==========================================
import * as ps from './parseStreamableHttpResponse.js';

var DEFAULT_MAX_SSE_BUFFER_BYTES = 16 * 1024 * 1024;

// Retain only the unfinished SSE frame and stop at the matching response.
export function readRpcEvents(response, id, resolve, reject, opts) {
  var maxBytes = (opts && Number(opts.maxBufferBytes) > 0)
    ? Number(opts.maxBufferBytes)
    : DEFAULT_MAX_SSE_BUFFER_BYTES;
  var pending = '';
  var settled = false;
  if (typeof response.setEncoding === 'function') {
    response.setEncoding('utf8');
  }

  function failStream(err) {
    if (settled) return;
    settled = true;
    reject(err);
  }

  function consume(chunk) {
    if (settled) return;
    pending += typeof chunk === 'string' ? chunk : String(chunk || '');
    if (Buffer.byteLength(pending, 'utf8') > maxBytes) {
      failStream(new Error('[MCP] SSE response buffer exceeded ' + maxBytes + ' byte limit'));
      if (typeof response.destroy === 'function') response.destroy();
      return;
    }
    var frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (var frame of frames) {
      if (!frame.trim() || !frame.includes('data:')) continue;
      var rpc = ps.extractJsonRpcFromHttpResponse(frame, 'text/event-stream', id);
      if (!rpc || (rpc.result === undefined && !rpc.error)) continue;
      settled = true;
      if (rpc.error) reject(new Error(rpc.error.message || 'MCP error'));
      else resolve(rpc.result);
      if (typeof response.destroy === 'function') response.destroy();
      return;
    }
  }

  function finish() {
    if (settled) return;
    if (pending) consume('\n\n');
    if (!settled) failStream(new Error('MCP stream ended without matching request ' + id));
  }
  response.on('data', consume);
  response.once('error', failStream);
  response.once('end', finish);
}
