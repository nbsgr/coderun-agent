// Read selected text members in memory. Never unpack paths, run macros or follow external links.
function entries(bytes) {
  var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  var end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < Math.max(0, bytes.length - 65557)) throw new Error('Choose an unencrypted ZIP archive.');
  var count = view.getUint16(end + 10, true);
  var cursor = view.getUint32(end + 16, true);
  if (count > 4000) throw new Error('Document contains too many entries.');
  var selected = [];
  for (var index = 0; index < count; index++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('Invalid ZIP directory.');
    var size = view.getUint32(cursor + 20, true);
    var nameLength = view.getUint16(cursor + 28, true);
    var name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    var offset = view.getUint32(cursor + 42, true);
    var method = view.getUint16(cursor + 10, true);
    cursor += 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    if (!/\.(txt|md|csv|tsv|json|ya?ml|js|ts|jsx|tsx|py|rs|go|java|css|html|sql|log|diff)$/i.test(name)) continue;
    if (/[:\\\x00-\x1f]|(^|\/)\.\.(\/|$)|^\//.test(name) || selected.length >= 32) throw new Error('Unsafe or oversized text archive.');
    if (view.getUint32(offset, true) !== 0x04034b50 || ![0, 8].includes(method)) throw new Error('Unsupported document compression.');
    var start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + size > bytes.length) throw new Error('Incomplete ZIP archive.');
    selected.push({ name, method, data: bytes.subarray(start, start + size) });
  }
  return selected.sort(compareMember);
}

function compareMember(a, b) {
  return a.name.localeCompare(b.name, 'en', { numeric: true });
}

async function readMember(entry, budget) {
  var stream = new Blob([entry.data]).stream();
  if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  var reader = stream.getReader();
  var text = '';
  var decoder = new TextDecoder();
  while (true) {
    var chunk = await reader.read();
    if (chunk.done) break;
    budget.left -= chunk.value.byteLength;
    if (budget.left < 0) {
      await reader.cancel();
      throw new Error('Expanded text exceeds 128 KiB. Choose fewer files.');
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

export async function extractArchive(bytes) {
  var budget = { left: 131072 };
  var output = '';
  for (var entry of entries(bytes)) {
    var content = await readMember(entry, budget);
    if (!content.includes('\0')) output += '\nFile ' + JSON.stringify(entry.name) + '\n' + content;
  }
  if (!output.trim()) throw new Error('No supported text files in archive.');
  return output;
}
