// ==========================================
// LOSSLESS SIDECARS FOR LARGE MESSAGE FIELDS
// ==========================================
var fields = ['content', 'thinking', 'reasoning_content', 'reasoning', 'thought', 'tool_calls', 'image', 'images', 'media', 'attachments', 'diff', 'signatures', 'result', 'childTurns', 'permissions', 'rawResult', 'executionArguments', 'originalArguments', 'contentVersions'];

// JSON encoding preserves structured blocks, literal strings and escaped code units.
export async function externalizeFields(dir, message, write) {
  var result = message;
  for (var field of fields) {
    var value = message[field];
    if (value == null) continue;
    if (field === 'content' && message.role === 'tool' && typeof value === 'string' &&
        !value.includes('data:image/') && !value.includes('![')) continue;
    if (typeof value === 'string' && value.length < 16384) continue;
    // Keep the text-specific blob layout for ordinary tool output.
    if (field === 'result' && (value.blobRef || (typeof value.content === 'string' && !value.content.includes('data:image/') && !value.content.includes('![') &&
        Buffer.byteLength(JSON.stringify(Object.assign({}, value, { content: '' }))) < 65536))) continue;
    var body = JSON.stringify(value);
    if (!body || Buffer.byteLength(body) < 65536) continue;
    var saved = await write(dir, body);
    if (!saved.ok) throw new Error('Could not persist message field ' + field);
    if (result === message) result = Object.assign({}, message, { fieldRefs: Object.assign({}, message.fieldRefs) });
    result.fieldRefs[field] = { hash: saved.hash, byteLength: saved.byteLength, encoding: 'json' };
    delete result[field];
  }
  return result;
}

// Missing data blocks replacement rather than committing a preview over the original.
export async function hydrateFields(dir, message, read) {
  if (!message?.fieldRefs) return message;
  var result = Object.assign({}, message);
  for (var field of Object.keys(message.fieldRefs)) {
    if (!fields.includes(field)) throw new Error('Unknown archived message field');
    var ref = message.fieldRefs[field];
    var loaded = await read(dir, ref.hash);
    if (!loaded.ok || Buffer.byteLength(loaded.content) !== ref.byteLength) throw new Error('Invalid archived field ' + field);
    result[field] = JSON.parse(loaded.content);
  }
  delete result.fieldRefs;
  return result;
}
