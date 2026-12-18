// ==========================================
// RECONCILE STREAMED AND FINAL RESPONSE TEXT PARTS
// ==========================================
// A provider may finish a part without sending an output item or final response.
export function readTextPart(parts, event, reasoning) {
  var output = event.output_index ?? 0;
  var index = event.summary_index ?? event.content_index ?? 0;
  var key = output + ':' + index;
  var previous = parts.get(key) || '';
  var text = event.delta;
  if (event.type.endsWith('.done')) {
    if (!event.text || previous.startsWith(event.text)) return '';
    if (!event.text.startsWith(previous)) throw new Error('Conflicting provider text part');
    text = event.text.slice(previous.length);
  }
  if (!text) return '';
  parts.set(key, previous + text);
  // Match the newline between reasoning sections in the complete item.
  return reasoning && !previous && index > 0 ? '\n' + text : String(text);
}
