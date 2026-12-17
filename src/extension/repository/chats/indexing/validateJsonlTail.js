// ==========================================
// JSONL APPEND BOUNDARY VALIDATION
// ==========================================
import * as fs from 'node:fs/promises';

// Separate an unterminated record without discarding any existing bytes.
export async function needsSeparator(file, size) {
  if (!size) return false;
  var handle = await fs.open(file, 'r');
  try {
    var byte = Buffer.alloc(1);
    var read = await handle.read(byte, 0, 1, size - 1);
    if (read.bytesRead !== 1 || (await handle.stat()).size !== size) throw new Error('JSONL changed during append');
    return byte[0] !== 10;
  } finally {
    await handle.close();
  }
}
