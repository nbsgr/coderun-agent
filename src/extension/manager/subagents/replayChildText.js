// ==========================================
// REPLAY STREAMED CHILD TEXT
// ==========================================
import * as tp from '../agent/thinkTagParser.js';

// Use the live parsers even when a reasoning marker is split across network chunks.
export function replayChildText(chunks) {
  var inline = {};
  var thinking = '';
  var content = '';
  var buffer = '';
  var inside = false;
  for (var chunk of chunks) {
    thinking += chunk.thinking || '';
    if (!chunk.content) continue;
    var parsed = tp.processThinkTags(chunk.content, inside, buffer);
    buffer = parsed.buffer;
    inside = parsed.inThinkTag;
    thinking += parsed.thinking;
    content += tp.processInlineToolMarkupChunk(parsed.content, inline).content;
  }
  content += tp.finishInlineToolMarkup(inline) || '';
  if (inside) thinking += buffer;
  else content += buffer;
  return { content, thinking };
}
