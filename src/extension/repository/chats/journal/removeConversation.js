// ==========================================
// DELETE A CONVERSATION UNDER ITS PUBLICATION LOCK
// ==========================================
import * as fs from 'node:fs/promises';
import * as pa from 'node:path';
import * as cr from 'node:crypto';
import * as wg from './withGeneration.js';
import * as rg from './restoreGeneration.js';

// Bind deletion to the original identity, even if a legacy filename is later reused.
function tombstone(directory, id) {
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

export async function removeConversation(directory, stem, id) {
  await rg.restoreGeneration(directory, stem);
  async function removeFiles() {
    for (var suffix of rg.suffixes) {
      try {
        await fs.unlink(pa.join(directory, stem + suffix));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  await wg.withGeneration(directory, stem, removeFiles);
  if (id) await fs.writeFile(tombstone(directory, id), '', { flush: true });
  for (var file of await fs.readdir(directory)) {
    if (file.startsWith(stem + '.idxp.')) await fs.unlink(pa.join(directory, file));
  }
}
