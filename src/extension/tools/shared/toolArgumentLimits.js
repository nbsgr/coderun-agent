// Serialized UTF-8 budgets. Allow larger payloads only for file content and patches.
var large = new Set(['write_file', 'write', 'edit_file', 'edit', 'patch_file']);
export var maxTurnBytes = 16 * 1024 * 1024;
export var maxCalls = 256;

export function argumentLimit(name) {
  return (!name || large.has(name) ? 8 : 1) * 1024 * 1024;
}

export function checkBytes(bytes, limit) {
  if (bytes > limit) throw new RangeError('Tool arguments exceed the ' + limit + ' byte limit. Split the operation into smaller calls.');
}

// Ignore brackets inside string literals, including escaped quotes.
export function validateArguments(value, name) {
  var text = typeof value === 'string' ? value : JSON.stringify(value);
  var limit = argumentLimit(name);
  checkBytes(text.length, limit);
  checkBytes(Buffer.byteLength(text), limit);
  var depth = 0;
  var quoted = false;
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (quoted && ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '{' || ch === '[')) {
      if (++depth > 64) throw new RangeError('Tool arguments exceed 64 nesting levels.');
    } else if (!quoted && (ch === '}' || ch === ']')) depth = Math.max(0, depth - 1);
  }
  return text;
}
