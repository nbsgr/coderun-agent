// ==========================================
// PROTECT MANUAL EDITS DURING FILE UNDO
// ==========================================
import * as cr from 'node:crypto';
import * as of from '../shared/openVerifiedFile.js';

// Older checkpoints have no recorded post-image. Preserve their original undo contract.
export async function verifyUndoContent(path, checkpoint, expected) {
  if (!checkpoint.extra_data) return;
  var meta = JSON.parse(checkpoint.extra_data);
  if (!Object.hasOwn(meta, 'afterHash')) return;
  var actual = null;
  if (expected) {
    if (!meta.afterHash || expected.size !== BigInt(meta.afterBytes)) throw new Error('Undo conflict. File changed after approval');
    var bytes = await of.readVerifiedFile(path, meta.afterBytes, 'undo');
    actual = cr.createHash('sha256').update(bytes).digest('hex');
  }
  if (actual !== meta.afterHash) throw new Error('Undo conflict. File changed after approval');
}
