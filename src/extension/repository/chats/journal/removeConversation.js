// ==========================================
// DELETE A CONVERSATION UNDER ITS PUBLICATION LOCK
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';

// Bind deletion to the original identity, even if a legacy filename is later reused.
export function tombstone(directory, id) {
  return pa.join(directory, '.removed-' + cr.createHash('sha256').update(String(id)).digest('hex'));
}

export async function assertWritable(directory, id) {
  try {
    await fs.access(tombstone(directory, id));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Conversation was deleted. Start a new conversation before saving.');
}
